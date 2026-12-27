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

test('a Relay cannot send log lines, and its error text is cut', () => {
  assert.equal(relayMessageSchema.safeParse({ type: 'logs', id: '1', entries: [] }).success, false);
  const error = { code: 'internal_error', message: 'x'.repeat(10_000) };
  const message = relayMessageSchema.parse({ type: 'error', id: '1', error });
  assert.equal(message.type === 'error' && message.error.message.length, 500);
});

test('accepts known, missing and future Relay management levels', () => {
  const message = { type: 'mcps', mcps: [] };
  assert.deepEqual(relayMessageSchema.parse({ ...message, managementLevel: 'url' }), {
    ...message,
    managementLevel: 'url',
  });
  assert.deepEqual(relayMessageSchema.parse(message), message);
  assert.deepEqual(relayMessageSchema.parse({ ...message, managementLevel: 'everything' }), {
    ...message,
    managementLevel: undefined,
  });
});
