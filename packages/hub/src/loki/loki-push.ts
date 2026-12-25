export interface LokiConfig {
  url: string;
  username?: string;
  password?: string;
  tenantId?: string;
}

export interface LokiStream {
  stream: Record<string, string>;
  values: [string, string][];
}

type PushOutcome = 'accepted' | 'too_old';

const pushPath = '/loki/api/v1/push';
const timeoutMs = 10_000;
const errorBodyLimit = 16 * 1024;
const ageRejection =
  /(?:^|\b\d+ errors? like: )\s*(?:entry for stream [^\n]*? has timestamp too old:|timestamp too old\b|(?:entry with timestamp [^\n]*? ignored, reason: ')?entry (?:too far behind|out of order)\b|greater_than_max_sample_age\b|too_far_behind\b|out_of_order\b)/im;

/** Reads only enough of a rejection to recognize it; the body is never logged. */
async function rejectsAge(response: Response): Promise<boolean> {
  const reader = response.body?.getReader();
  if (!reader) {
    return false;
  }
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (bytes < errorBodyLimit) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk = value.subarray(0, errorBodyLimit - bytes);
      bytes += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  return ageRejection.test(text);
}

/** Keeps a built-in network error code, never request data or a remote error message. */
function networkCause(error: unknown): Error | undefined {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  if (!(cause instanceof Error) || !('code' in cause) || typeof cause.code !== 'string') {
    return undefined;
  }
  if (!/^(?:E[A-Z0-9]+|UND_ERR_[A-Z_]+)$/.test(cause.code)) {
    return undefined;
  }
  return new Error(cause.code);
}

/** Builds a credential-safe client for the official Loki JSON push endpoint. */
export function createLokiPush(config: LokiConfig): (streams: LokiStream[]) => Promise<PushOutcome> {
  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    throw new Error('Loki URL must be a valid absolute HTTP or HTTPS address.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Loki URL must use HTTP or HTTPS without embedded credentials, a query or a fragment.');
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = basePath.endsWith(pushPath) ? basePath : basePath + pushPath;

  const { username, password, tenantId } = config;
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (username !== undefined || password !== undefined) {
    if (!username || username.includes(':') || password === undefined) {
      throw new Error('Loki basic auth requires a username without a colon and a password.');
    }
    headers.set('Authorization', `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`);
  }
  if (tenantId !== undefined) {
    try {
      if (!tenantId.trim()) {
        throw new Error('Empty tenant ID');
      }
      headers.set('X-Scope-OrgID', tenantId);
    } catch {
      throw new Error('Loki tenant ID must be a nonempty HTTP header value.');
    }
  }

  return async (streams) => {
    let status: number;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ streams }),
        signal,
        redirect: 'manual',
      });
      status = response.status;
      if (status === 204) {
        return 'accepted';
      }
      if (status === 400) {
        if (await rejectsAge(response)) {
          return 'too_old';
        }
      } else {
        await response.body?.cancel();
      }
    } catch (error) {
      if (signal.aborted) {
        throw new Error('Loki push timed out after 10 seconds.');
      }
      throw new Error('Loki push failed before receiving a usable response. Check the address and connection.', {
        cause: networkCause(error),
      });
    }
    if (status === 401) {
      throw new Error('Loki push failed (HTTP 401): authentication rejected. Check the username and password.');
    }
    if (status === 403) {
      throw new Error('Loki push failed (HTTP 403): access denied. Check tenant and write permissions.');
    }
    if (status === 429) {
      throw new Error('Loki push failed (HTTP 429): rate limited.');
    }
    if (status === 260) {
      throw new Error('Loki push failed (HTTP 260): ingestion is blocked.');
    }
    if (status >= 200 && status < 300) {
      throw new Error(`Loki push returned HTTP ${status} without the expected 204 acknowledgment.`);
    }
    throw new Error(`Loki push failed (HTTP ${status}).`);
  };
}
