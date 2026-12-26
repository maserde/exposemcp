import { AsyncLocalStorage } from 'node:async_hooks';
import type { FetchLike } from '@modelcontextprotocol/client';
import { Agent, fetch, type RequestInit } from 'undici';

export interface McpHttp {
  fetch: FetchLike;
  /** Runs a tool request with a callback scoped to failures in that request's response stream. */
  runTool<T>(onStreamError: (error: unknown) => void, run: () => Promise<T>): Promise<T>;
  /** Destroys the HTTP agent and closes connections owned by this MCP transport. */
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
    /** Forwards response chunks and reports read failures to the originating call's stream error callback. */
    async pull(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> {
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
    /** Forwards cancellation and its reason to the underlying response stream. */
    cancel(reason: unknown): Promise<void> {
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** Keeps all connection-owned HTTP resources in one place. */
export function mcpHttp(connectionSignal: AbortSignal): McpHttp {
  // Use the same Undici version for fetch and its dispatcher. The SDK owns the request deadline.
  const agent = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
  const toolScope = new AsyncLocalStorage<(error: unknown) => void>();
  return {
    /** Combines request and connection cancellation, and tracks SSE read failures for the current tool call. */
    async fetch(input: URL | string, init?: globalThis.RequestInit): Promise<Response> {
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
    runTool<T>(onStreamError: (error: unknown) => void, run: () => Promise<T>): Promise<T> {
      return toolScope.run(onStreamError, run);
    },
    async close(): Promise<void> {
      await agent.destroy();
    },
  };
}
