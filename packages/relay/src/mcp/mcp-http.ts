import { AsyncLocalStorage } from 'node:async_hooks';
import { lookup } from 'node:dns';
import type { LookupFunction } from 'node:net';
import type { FetchLike } from '@modelcontextprotocol/client';
import { Agent, fetch, type RequestInit } from 'undici';

export interface McpHttp {
  url: URL;
  fetch: FetchLike;
  runTool<T>(onStreamError: (error: unknown) => void, run: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** SDK 2.6 reports broken result streams through a shared onerror, without settling the originating call. */
function watchToolStream(
  response: Response,
  stream: ReadableStream<Uint8Array>,
  onError: (error: unknown) => void,
): Response {
  const reader = stream.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          controller.close();
        } else {
          controller.enqueue(result.value);
        }
      } catch (error) {
        onError(error);
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** Keep the JetBrains Host rewrite and all connection-owned HTTP resources in one place. */
export function mcpHttp(url: URL, connectionSignal: AbortSignal, lookupAddress: LookupFunction = lookup): McpHttp {
  const host = url.hostname;
  const endpoint = new URL(url);
  const rewriteHost = host === 'host.docker.internal';
  if (rewriteHost) {
    endpoint.hostname = 'localhost';
  }
  // Use the same Undici version for fetch and its dispatcher. The SDK owns the request deadline.
  const agent = new Agent({
    headersTimeout: 0,
    bodyTimeout: 0,
    ...(rewriteHost && {
      connect: {
        lookup(hostname, options, callback) {
          lookupAddress(hostname === 'localhost' ? host : hostname, options, callback);
        },
      },
    }),
  });
  const toolScope = new AsyncLocalStorage<(error: unknown) => void>();
  return {
    url: endpoint,
    async fetch(input, init) {
      // The owner approves one exact address (BE-17). The SDK would follow a redirect from port 80 to port 443.
      const { origin } = new URL(input);
      if (origin !== endpoint.origin) {
        throw new Error(`The MCP redirects to ${origin}. Use this address in mcp.json if it is correct.`);
      }
      const signal = init?.signal ? AbortSignal.any([init.signal, connectionSignal]) : connectionSignal;
      const raw = await fetch(input, { ...init, signal, dispatcher: agent } as RequestInit);
      // The SDK uses Fetch methods common to both Response types, not the Node iterator disposal type.
      const response = raw as unknown as Response;
      const onError = toolScope.getStore();
      if (onError && response.body && response.headers.get('content-type')?.split(';')[0] === 'text/event-stream') {
        return watchToolStream(response, response.body, onError);
      }
      return response;
    },
    runTool(onStreamError, run) {
      return toolScope.run(onStreamError, run);
    },
    async close() {
      await agent.destroy();
    },
  };
}
