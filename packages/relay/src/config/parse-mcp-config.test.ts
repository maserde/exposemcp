import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMcpConfig } from './parse-mcp-config.ts';

/** Serialize fixture entries in the on-disk format. */
function config(mcpServers: Record<string, unknown>): string {
  return JSON.stringify({ mcpServers });
}

test('parses URL and command entries with defaults and interpolation', () => {
  const result = parseMcpConfig(
    config({
      'http-1': { url: 'http://${HOST}/mcp', headers: { Authorization: 'Bearer ${VALUE}' } },
      sse: { url: 'https://${HOST}/sse', type: 'sse' },
      short: { command: 'npx' },
      full: { command: 'docker', args: ['${VALUE}'], env: { X: '${EMPTY}' } },
    }),
    { HOST: 'localhost:9100', VALUE: 'fixture', EMPTY: '' },
  );
  assert.deepEqual(result, {
    entries: [
      { name: 'http-1', url: 'http://localhost:9100/mcp', type: 'http', headers: { Authorization: 'Bearer fixture' } },
      { name: 'sse', url: 'https://localhost:9100/sse', type: 'sse' },
      { name: 'short', command: 'npx' },
      { name: 'full', command: 'docker', args: ['fixture'], env: { X: '' } },
    ],
    errors: [],
  });
});

test('keeps valid entries alongside errors without exposing substitutions', () => {
  const result = parseMcpConfig(
    config({
      good: { url: 'https://example.test/mcp' },
      mixed: { url: 'https://example.test/mcp', command: 'npx' },
      missing: { command: 'npx', args: ['${KNOWN}', '${MISSING}'] },
      'Invalid-name': { command: 'npx' },
      'bad-url': { url: '${KNOWN}' },
      'bad-field': { command: 'npx', runtime: 'host' },
    }),
    { KNOWN: 'fixture-private-value' },
  );
  assert.deepEqual(
    result.entries.map(({ name }) => name),
    ['good'],
  );
  assert.deepEqual(
    result.errors.map(({ name }) => name),
    ['mixed', 'missing', 'Invalid-name', 'bad-url', 'bad-field'],
  );
  assert.match(result.errors[0]!.message, /exactly one/);
  assert.match(result.errors[1]!.message, /MISSING.*missing/);
  assert.doesNotMatch(JSON.stringify(result.errors), /fixture-private-value/);
});

test('rejects invalid JSON and an invalid top-level shape', () => {
  assert.throws(() => parseMcpConfig('{', {}), /mcp\.json is not valid JSON/);
  assert.throws(() => parseMcpConfig('{"mcpServers":[]}', {}), /mcpServers must be an object/);
});

test('accepts valid hostname labels and rejects hyphens at either edge', () => {
  const entry = { url: 'http://localhost:9100/mcp' };
  const maxLength = `a${'-'.repeat(38)}9`;
  const result = parseMcpConfig(
    config({
      a: entry,
      'my-mcp': entry,
      [maxLength]: entry,
      '-left': entry,
      'right-': entry,
      '-': entry,
      [`${maxLength}a`]: entry,
    }),
    {},
  );
  assert.deepEqual(
    result.entries.map(({ name }) => name),
    ['a', 'my-mcp', maxLength],
  );
  assert.deepEqual(
    result.errors.map(({ name }) => name),
    ['-left', 'right-', '-', `${maxLength}a`],
  );
});
