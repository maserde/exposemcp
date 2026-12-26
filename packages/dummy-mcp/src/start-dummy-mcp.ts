import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { type CallToolResult, createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { MAX_DUMMY_TOOL_RESULT_BYTES, MAX_TIMER_DELAY_MS } from './dummy-mcp-constants.ts';

export const DUMMY_FAILURE_MESSAGE = 'Dummy MCP tool failed on purpose.';

interface DummyMcpOptions {
  port: number;
  host?: string;
}

interface DummyMcp {
  url: string;
  /** Closes the HTTP listener, active connections, and MCP handler, reusing the same shutdown promise on repeat calls. */
  close(): Promise<void>;
  /** Reports whether the slow test tool observed cancellation since startup. */
  wasCancelled(): boolean;
}

/** Return a text result without writing it to the console. */
function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

/** Register the same tools for each protocol revision. */
function createDummyServer(onCancel: () => void): McpServer {
  const server = new McpServer({ name: 'dummy-mcp', version: '0.4.0' }, { logger: {} });

  server.registerTool('echo', { inputSchema: z.object({ text: z.string() }) }, ({ text }) => textResult(text));
  server.registerTool('fail', {}, () => {
    throw new Error(DUMMY_FAILURE_MESSAGE);
  });
  server.registerTool(
    'slow',
    {
      inputSchema: z.object({ steps: z.int().min(1), delayMs: z.int().min(0).max(MAX_TIMER_DELAY_MS) }),
    },
    async ({ steps, delayMs }, { mcpReq }) => {
      const { signal, notify, _meta } = mcpReq;
      const progressToken = _meta?.progressToken;
      try {
        for (let step = 1; step <= steps; step += 1) {
          await delay(delayMs, undefined, { signal });
          if (progressToken !== undefined) {
            await notify({ method: 'notifications/progress', params: { progressToken, progress: step, total: steps } });
          }
        }
      } catch (error) {
        if (signal.aborted) {
          onCancel();
        }
        throw error;
      }
      return textResult('Slow tool finished.');
    },
  );
  server.registerTool(
    'silent',
    {
      inputSchema: z.object({ durationMs: z.int().min(0).max(MAX_TIMER_DELAY_MS) }),
    },
    async ({ durationMs }, { mcpReq }) => {
      await delay(durationMs, undefined, { signal: mcpReq.signal });
      return textResult('Silent tool finished.');
    },
  );
  server.registerTool(
    'large',
    {
      inputSchema: z.object({
        bytes: z.int().min(0).max(MAX_DUMMY_TOOL_RESULT_BYTES),
      }),
    },
    ({ bytes }) => textResult('x'.repeat(bytes)),
  );

  return server;
}

/** Starts the dummy MCP on the requested host and port and returns an idempotent shutdown handle. */
export async function startDummyMcp({ port, host = '127.0.0.1' }: DummyMcpOptions): Promise<DummyMcp> {
  let cancelled = false;
  const sdk = createMcpHandler(
    () =>
      createDummyServer(() => {
        cancelled = true;
      }),
    { keepAliveMs: 0, logger: {} },
  );
  const handle = toNodeHandler(sdk);
  const server = createServer((request, response) => {
    if (request.url?.split('?')[0] !== '/mcp') {
      response.writeHead(404).end();
      return;
    }
    void handle(request, response).catch((error: unknown) => {
      response.destroy(error instanceof Error ? error : new Error('MCP response failed.', { cause: error }));
    });
  });
  try {
    const listening = once(server, 'listening');
    server.listen(port, host);
    await listening;
  } catch (cause) {
    await sdk.close();
    throw new Error('Dummy MCP failed to listen.', { cause });
  }
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Dummy MCP did not bind a TCP port.');
  }
  const urlHost =
    address.family === 'IPv6'
      ? `[${address.address === '::' ? '::1' : address.address}]`
      : address.address === '0.0.0.0'
        ? '127.0.0.1'
        : address.address;
  let closing: Promise<void> | undefined;
  return {
    url: `http://${urlHost}:${address.port}/mcp`,
    close(): Promise<void> {
      if (!closing) {
        const closed = new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
        server.closeAllConnections();
        closing = Promise.all([closed, sdk.close()]).then(() => undefined);
      }
      return closing;
    },
    wasCancelled(): boolean {
      return cancelled;
    },
  };
}
