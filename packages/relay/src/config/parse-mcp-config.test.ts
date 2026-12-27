import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mcpLogFilter } from '@exposemcp/relay/mcp/mcp-error-diagnostics.ts';
import { parseMcpConfig } from './parse-mcp-config.ts';

/** Serialize fixture entries in the on-disk format. */
function config(mcpServers: Record<string, unknown>): string {
  return JSON.stringify({ mcpServers });
}

/** Checks that both transports retain variable provenance without changing transport values. */
test('parses URL and command entries with defaults and interpolation', (): void => {
  const host = 'localhost:9100';
  const value = 'fixture';
  const result = parseMcpConfig(
    config({
      'http-1': { url: 'http://${HOST}/mcp', headers: { Authorization: 'Bearer ${VALUE}' } },
      sse: { url: 'https://${HOST}/sse', type: 'sse' },
      short: { command: 'npx' },
      full: { command: 'docker', args: ['${VALUE}'], env: { X: '${EMPTY}' } },
    }),
    { HOST: host, VALUE: value, EMPTY: '' },
  );
  assert.deepEqual(result, {
    entries: [
      {
        name: 'http-1',
        url: 'http://localhost:9100/mcp',
        type: 'http',
        headers: { Authorization: 'Bearer fixture' },
        variableValues: [host, value],
      },
      { name: 'sse', url: 'https://localhost:9100/sse', type: 'sse', variableValues: [host] },
      { name: 'short', command: 'npx' },
      {
        name: 'full',
        command: 'docker',
        args: [value],
        env: { X: '' },
        variableValues: [value, ''],
      },
    ],
    errors: [],
  });
});

/** Checks both masking limits, including substitutions embedded in a longer configured value. */
test('masks substituted fragments at four characters and leaves short literal settings readable', (): void => {
  const shortVariable = 'q?Z';
  const variable = 'A.$x';
  const shortLiteral = 'hG4fE3d';
  const literal = 'cD3eF4gH';
  const {
    entries: [entry],
  } = parseMcpConfig(
    config({
      demo: {
        command: 'fixture',
        args: ['--token=${TOKEN}', '${SHORT}'],
        env: {
          LONG: literal,
          SHORT: shortLiteral,
          FLAG: 'true',
          COUNT: '1',
        },
      },
    }),
    { TOKEN: variable, SHORT: shortVariable },
  );
  assert.ok(entry && 'command' in entry);
  const filter = mcpLogFilter(entry);
  assert.equal(filter(variable), '[redacted]');
  assert.equal(filter(literal), '[redacted]');
  for (const value of [shortVariable, shortLiteral, 'true', '1']) {
    assert.equal(filter(value), value);
  }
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

/** Checks positional JSON diagnostics without retaining V8's quoted source as a cause. */
test('reports a JSON error position when available and never attaches the quoted input', (): void => {
  assert.throws((): ReturnType<typeof parseMcpConfig> => parseMcpConfig('{\n  "fixture": 1,\n}', {}), {
    message: 'mcp.json is not valid JSON (line 3, column 1).',
  });
  assert.throws((): ReturnType<typeof parseMcpConfig> => parseMcpConfig('{} trailing', {}), {
    message: 'mcp.json is not valid JSON (line 1, column 4).',
  });
  assert.throws(
    (): ReturnType<typeof parseMcpConfig> => parseMcpConfig('not-a-real-credential', {}),
    (error: unknown): boolean => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'mcp.json is not valid JSON.');
      assert.equal(error.cause, undefined);
      return true;
    },
  );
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
