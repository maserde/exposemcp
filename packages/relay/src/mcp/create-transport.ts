import type { HostLaunch, Launch } from '@mcp-platform/shared';
import type { Transport } from '@modelcontextprotocol/client';
import {
  type FetchLike,
  SdkErrorCode,
  SdkHttpError,
  SSEClientTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { McpUrlEntry } from '../config/parse-mcp-config.ts';
import type { RunnerConnection } from '../host-runner/runner-connection.ts';
import { StdioTransport } from '../host-runner/stdio-transport.ts';
import { LauncherTransport } from './launcher-transport.ts';
import { type McpHttp, mcpHttp } from './mcp-http.ts';

export type McpSessionEntry =
  | McpUrlEntry
  | { name: string; socketPath: string; launch: Launch }
  | { name: string; runner: RunnerConnection; launch: HostLaunch };

/** Creates a transport and only allocates HTTP resources for a URL entry. */
export function createTransport(
  entry: McpSessionEntry,
  signal: AbortSignal,
  onLog: (line: string) => void,
): { transport: Transport; http?: McpHttp } {
  if ('runner' in entry) {
    return {
      transport: new StdioTransport(
        ({ receive, finish }) => entry.runner.startRun(entry.launch, receive, finish),
        onLog,
        (message) => message,
      ),
    };
  }
  if ('launch' in entry) {
    return { transport: new LauncherTransport({ ...entry, onLog }) };
  }
  const http = mcpHttp(new URL(entry.url), signal);
  return { transport: createHttpTransport(entry, http), http };
}

/** SSE is deprecated in the protocol, but older MCPs still need it (BE-07). */
function createHttpTransport(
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
