import { SdkError, SdkErrorCode, SdkHttpError, SseError } from '@modelcontextprotocol/client';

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
