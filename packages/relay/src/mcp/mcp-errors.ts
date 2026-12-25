import type { HostLaunch, Launch } from '@mcp-platform/shared';
import { SdkError, SdkErrorCode, SdkHttpError, SseError } from '@modelcontextprotocol/client';

/** Preserves the underlying transport failure in a connection error. */
export function connectionClosed(message: string, cause?: unknown): SdkError {
  return new SdkError(SdkErrorCode.ConnectionClosed, message, undefined, { cause });
}

/** Shorter values are settings such as "true" or "1". Masking them would make the log unreadable. */
const MIN_SECRET_LENGTH = 8;

/** Masks configured launch values before a stdio diagnostic is logged. */
export function launchLogFilter(launch: Launch | HostLaunch): (text: string) => string {
  const args = 'source' in launch ? launch.source.args : launch.args;
  const minimumLength = 'source' in launch ? MIN_SECRET_LENGTH : 1;
  const values = [...new Set([...Object.values(launch.env), ...args])].filter((value) => value.length >= minimumLength);
  if (values.length === 0) {
    return (text) => text;
  }
  values.sort((a, b) => b.length - a.length);
  return (text) => values.reduce((line, value) => line.replaceAll(value, () => '[redacted]'), text);
}

/** Keeps SDK and validation payloads out of stdio logs while retaining useful failure fields. */
export function stdioErrorForLog(error: unknown, filter: (text: string) => string): object {
  if (!(error instanceof Error)) {
    return { message: 'The MCP failed with an unknown error.' };
  }
  const code =
    'code' in error && (typeof error.code === 'string' || typeof error.code === 'number') ? error.code : undefined;
  return {
    type: error.constructor.name,
    code,
    message: filter(error.message).slice(0, 2_000),
    ...(error.cause instanceof Error && 'code' in error.cause && typeof error.cause.code === 'string'
      ? { causeCode: error.cause.code }
      : {}),
  };
}

const networkCodes = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/** Classify failed HTTP exchanges and transport errors, not JSON-RPC errors. */
export function isConnectionError(error: unknown): boolean {
  if (error instanceof SdkHttpError) {
    return error.status === 404 || error.status === 408 || error.status >= 500;
  }
  if (error instanceof SdkError) {
    return error.code === SdkErrorCode.ConnectionClosed || error.code === SdkErrorCode.NotConnected;
  }
  for (let current = error; current instanceof Error; current = current.cause) {
    if (
      current instanceof SseError ||
      ('code' in current && typeof current.code === 'string' && networkCodes.has(current.code))
    ) {
      return true;
    }
  }
  return false;
}

/** Keep the SDK's HTTP response body out of the logger's error serializer. */
export function mcpErrorForLog(error: unknown): unknown {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof SdkHttpError) {
      return {
        type: 'SdkHttpError',
        code: current.code,
        status: current.status,
        message: `MCP endpoint returned HTTP ${current.status}.`,
      };
    }
  }
  return error;
}
