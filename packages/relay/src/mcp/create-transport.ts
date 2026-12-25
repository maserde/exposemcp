import {
  type FetchLike,
  SdkErrorCode,
  SdkHttpError,
  SSEClientTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { McpUrlEntry } from '../config/parse-mcp-config.ts';
import type { McpHttp } from './mcp-http.ts';

/** SSE is deprecated in the protocol, but older MCPs still need it (BE-07). */
export function createTransport(
  { type, headers }: McpUrlEntry,
  http: McpHttp,
): SSEClientTransport | StreamableHTTPClientTransport {
  const options = { redirectPolicy: 'same-origin' as const, requestInit: { headers } };
  return type === 'sse'
    ? new SSEClientTransport(http.url, { ...options, fetch: withoutErrorBody(http.fetch) })
    : new StreamableHTTPClientTransport(http.url, { ...options, fetch: http.fetch });
}

/** The SSE transport would otherwise put the raw response body into the error message. */
function withoutErrorBody(fetch: FetchLike): FetchLike {
  return async (url, init) => {
    const response = await fetch(url, init);
    if (init?.method !== 'POST' || response.status < 400) {
      return response;
    }
    await response.body?.cancel();
    throw new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, `MCP endpoint returned HTTP ${response.status}.`, {
      status: response.status,
    });
  };
}
