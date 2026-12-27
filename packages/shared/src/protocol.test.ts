import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeMessageIssues } from '@exposemcp/shared/connection/socket.ts';
import { z } from 'zod';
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

test('bounds schema diagnostics without logging received values or messages', () => {
  const schema = z.object({
    newField: z.array(z.object({ extraField: z.string().refine(() => false, 'private-message') })),
  });
  const checked = schema.safeParse({ newField: Array.from({ length: 20 }, () => ({ extraField: 'private-value' })) });
  assert.equal(checked.success, false);
  const issues = safeMessageIssues(checked.error);
  assert.equal(issues?.length, 12);
  assert.deepEqual(issues?.[1], { code: 'custom', path: ['newField', 1, 'extraField'] });
  assert.doesNotMatch(JSON.stringify(issues), /private-message|private-value/);
  const long = new z.ZodError([{ code: 'custom', message: 'private', path: ['a'.repeat(300), 'omitted'] }]);
  assert.deepEqual(safeMessageIssues(long), [{ code: 'custom', path: ['a'.repeat(160)] }]);
});
