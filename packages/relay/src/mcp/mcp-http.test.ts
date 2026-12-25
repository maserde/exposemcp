import assert from 'node:assert/strict';
import { lookup } from 'node:dns';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { mcpHttp } from './mcp-http.ts';

test('host.docker.internal is resolved separately while Host remains localhost and port', {
  timeout: 4_000,
}, async (t) => {
  let host: string | undefined;
  const server = createServer((request, response) => {
    host = request.headers.host;
    response.writeHead(204).end();
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const lookedUp: string[] = [];
  const localLookup: NonNullable<Parameters<typeof mcpHttp>[2]> = (name, options, callback) => {
    lookedUp.push(name);
    lookup('127.0.0.1', options, callback);
  };
  const controller = new AbortController();
  const http = mcpHttp(new URL(`http://host.docker.internal:${address.port}/mcp`), controller.signal, localLookup);
  t.after(() => http.close());
  const response = await http.fetch(http.url);
  assert.equal(response.status, 204);
  assert.deepEqual(lookedUp, ['host.docker.internal']);
  assert.equal(host, `localhost:${address.port}`);
});

test('refuses a redirect to another port, also from http to https on the same host', async (t) => {
  const http = mcpHttp(new URL('http://host.docker.internal/mcp'), new AbortController().signal);
  t.after(() => http.close());
  for (const url of ['https://localhost/mcp', 'http://localhost:81/mcp', 'http://example.com/mcp']) {
    await assert.rejects(async () => http.fetch(url), /The MCP redirects to/);
  }
});
