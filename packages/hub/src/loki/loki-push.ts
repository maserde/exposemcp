import { LOKI_ERROR_BODY_MAX_BYTES, LOKI_PUSH_PATH, LOKI_PUSH_TIMEOUT_MS } from './loki-constants.ts';
import { lokiErrors } from './loki-errors.ts';
export interface LokiConfig {
  url: string;
  username?: string;
  password?: string;
  tenantId?: string;
}

export interface LokiStream {
  stream: Record<string, string>;
  values: [timestampNs: string, line: string][];
}

type PushOutcome = 'accepted' | 'too_old';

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
    while (bytes < LOKI_ERROR_BODY_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk = value.subarray(0, LOKI_ERROR_BODY_MAX_BYTES - bytes);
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
  return lokiErrors.safeNetworkCause(cause.code);
}

/** Builds a credential-safe client for the official Loki JSON push endpoint. */
export function createLokiPush(config: LokiConfig): (streams: LokiStream[]) => Promise<PushOutcome> {
  let url: URL;
  try {
    url = new URL(config.url);
  } catch {
    throw lokiErrors.invalidAbsoluteUrl();
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw lokiErrors.unsupportedUrlParts();
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = basePath.endsWith(LOKI_PUSH_PATH) ? basePath : basePath + LOKI_PUSH_PATH;

  const { username, password, tenantId } = config;
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (username !== undefined || password !== undefined) {
    if (!username || username.includes(':') || password === undefined) {
      throw lokiErrors.invalidBasicAuth();
    }
    headers.set('Authorization', `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`);
  }
  if (tenantId !== undefined) {
    if (!/^[\x21-\x7e]+$/.test(tenantId)) {
      throw lokiErrors.invalidTenantId();
    }
    headers.set('X-Scope-OrgID', tenantId);
  }

  return async (streams) => {
    let status: number;
    const signal = AbortSignal.timeout(LOKI_PUSH_TIMEOUT_MS);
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
        throw lokiErrors.pushTimedOut();
      }
      throw lokiErrors.pushConnectionFailed(networkCause(error));
    }
    if (status === 401) {
      throw lokiErrors.authenticationRejected();
    }
    if (status === 403) {
      throw lokiErrors.pushAccessDenied();
    }
    if (status === 429) {
      throw lokiErrors.pushRateLimited();
    }
    if (status === 260) {
      throw lokiErrors.ingestionBlocked();
    }
    if (status >= 200 && status < 300) {
      throw lokiErrors.unexpectedAcknowledgment(status);
    }
    throw lokiErrors.pushFailed(status);
  };
}
