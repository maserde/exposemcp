import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import type { Transport } from '@modelcontextprotocol/client';
import {
  type FetchLike,
  SdkErrorCode,
  SdkHttpError,
  SSEClientTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { McpCommandEntry, McpEntry, McpUrlEntry } from '../config/parse-mcp-config.ts';
import { type McpHttp, mcpHttp } from './mcp-http.ts';

/** Creates a transport and only allocates HTTP resources for a URL entry. */
export function createTransport(
  entry: McpEntry,
  signal: AbortSignal,
  onLog: (line: string) => void,
): { transport: Transport; http?: McpHttp } {
  if ('command' in entry) {
    return { transport: createStdioTransport(entry, onLog) };
  }
  const http = mcpHttp(signal);
  return { transport: createHttpTransport(entry, http), http };
}

/**
 * The MCP runs as the same OS user as the Relay (BE-53). The SDK passes only a few variables on, such as PATH and HOME,
 * so an MCP does not see the secrets of the others in its environment.
 */
function createStdioTransport({ command, args, env }: McpCommandEntry, onLog: (line: string) => void): Transport {
  const transport = new StdioClientTransport({ command, args, env, cwd: homedir(), stderr: 'pipe' });
  createInterface({ input: transport.stderr as Readable }).on('line', onLog);
  return transport;
}

/** SSE is deprecated in the protocol, but older MCPs still need it (BE-07). */
function createHttpTransport(
  { url, type, headers }: McpUrlEntry,
  http: McpHttp,
): SSEClientTransport | StreamableHTTPClientTransport {
  const options = { redirectPolicy: 'same-origin' as const, requestInit: { headers } };
  return type === 'sse'
    ? new SSEClientTransport(new URL(url), { ...options, fetch: withoutErrorBody(http.fetch) })
    : new StreamableHTTPClientTransport(new URL(url), { ...options, fetch: http.fetch });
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
