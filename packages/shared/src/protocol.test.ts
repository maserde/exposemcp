import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hubMessageSchema, relayMessageSchema } from './protocol.ts';

test('keeps extra fields that an MCP adds to its tools and results', () => {
  const tool = {
    name: 'echo',
    inputSchema: { type: 'object', required: ['text'] },
    annotations: { readOnlyHint: true },
  };
  const mcps = {
    type: 'mcps',
    mcps: [{ name: 'dummy', status: 'online', protocolVersion: '2026-07-28', tools: [tool] }],
  };
  const result = {
    type: 'result',
    id: '1',
    result: { content: [{ type: 'text', text: 'hé' }], structuredContent: { a: 1 } },
  };
  assert.deepEqual(relayMessageSchema.parse(mcps), mcps);
  assert.deepEqual(relayMessageSchema.parse(result), result);
});

test('refuses unknown message types and unknown error codes', () => {
  assert.equal(hubMessageSchema.safeParse({ type: 'shutdown' }).success, false);
  assert.equal(
    relayMessageSchema.safeParse({ type: 'error', id: '1', error: { code: 'nope', message: 'x' } }).success,
    false,
  );
});
