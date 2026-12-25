import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPinned, parseMcpConfig } from './parse-mcp-config.ts';

test('accepts exact npx versions in positional and package option forms', () => {
  for (const args of [
    ['-y', 'example@1.2.3', '--port', 'xy'],
    ['--', '@scope/name@1.0.1'],
    ['-p', '@scope/name@1.0.1-rc.1+build', 'bin'],
    ['--package', 'example@0.0.0'],
    ['--package=example@1.2.3'],
  ]) {
    assert.equal(isPinned('npx', args), true);
  }
});

test('accepts exact uvx versions from the package and from options', () => {
  for (const args of [
    ['example@1.2'],
    ['example==1.2.3'],
    ['--from', 'example==1.2.3rc1', 'bin'],
    ['--from=example@1.2.3-rc.1', 'bin'],
    ['--from=example==1.2.3.post1+local', 'bin'],
  ]) {
    assert.equal(isPinned('uvx', args), true);
  }
});

test('rejects missing packages, unpinned specs, tags, ranges and incomplete versions', () => {
  for (const args of [
    [],
    ['-y'],
    ['--'],
    ['--package'],
    ['--package='],
    ['-p', '--quiet'],
    ['example'],
    ['@scope/name'],
    ['example@latest'],
    ['example@next'],
    ['example@^1.2.3'],
    ['example@~1.2.3'],
    ['example@1.2'],
    ['example@01.2.3'],
    ['example@1.2.3-01'],
    ['example@1.2.3 || 2.0.0'],
    ['example==1.2.3'],
    ['example@1.2.3\n'],
    ['@1.2.3'],
  ]) {
    assert.equal(isPinned('npx', args), false);
  }
  for (const args of [
    [],
    ['--from'],
    ['--from='],
    ['example==1.*'],
    ['example>=1.2.3'],
    ['example@latest'],
    ['example==1.2, <2'],
    ['example==1.2.3junk'],
    ['example===1.2.3'],
  ]) {
    assert.equal(isPinned('uvx', args), false);
  }
});

test('collects warnings only for valid container package entries without a fixed version', () => {
  const result = parseMcpConfig(
    config({
      scoped: { command: 'npx', args: ['--package=@scope/name@latest', 'bin'] },
      python: { command: 'uvx', args: ['--from', 'python-mcp>=1.2', 'bin'] },
      pinned: { command: 'npx', args: ['example@${VERSION}'] },
      host: { command: 'npx', runtime: 'host', args: ['example@latest'] },
      empty: { command: 'uvx', args: ['--quiet'] },
      other: { command: 'local-mcp', args: ['example@latest'] },
      invalid: { command: 'uvx', args: ['example', '${UNKNOWN}'] },
      image: { image: 'example/mcp:1', args: ['uvx', 'example@latest'] },
      url: { url: 'https://example.test/mcp' },
    }),
    { VERSION: '1.2.3' },
  );
  assert.deepEqual(result.warnings, [
    {
      name: 'scoped',
      message: '"@scope/name" has no fixed version, so it can change at any start. Add one, such as @scope/name@1.2.3.',
    },
    {
      name: 'python',
      message: '"python-mcp" has no fixed version, so it can change at any start. Add one, such as python-mcp@1.2.3.',
    },
  ]);
  assert.deepEqual(
    result.errors.map(({ name }) => name),
    ['invalid'],
  );
});

test('does not expose environment substitutions in pinning warnings', () => {
  const { warnings } = parseMcpConfig(
    config({
      expanded: { command: 'npx', args: ['${PACKAGE}'] },
      version: { command: 'uvx', args: ['--from=example@${VERSION}'] },
    }),
    { PACKAGE: 'fixture-private-package@latest', VERSION: 'fixture-private-version' },
  );
  assert.equal(warnings.length, 2);
  assert.doesNotMatch(JSON.stringify(warnings), /fixture-private/);
  assert.match(warnings[1]!.message, /"example" has no fixed version/);
});

/** Serialize fixture entries in the on-disk format. */
function config(mcpServers: Record<string, unknown>): string {
  return JSON.stringify({ mcpServers });
}

test('parses URL, command and image entries with defaults and interpolation', () => {
  const result = parseMcpConfig(
    config({
      'http-1': { url: 'http://${HOST}/mcp', headers: { Authorization: 'Bearer ${VALUE}' } },
      sse: { url: 'https://${HOST}/sse', type: 'sse' },
      container: { command: 'npx' },
      host: { command: 'local-mcp', runtime: 'host', args: ['${VALUE}'], env: { X: '${EMPTY}' } },
      image: { image: 'example/mcp:1', args: ['--flag=${VALUE}'], env: { X: '${VALUE}' } },
    }),
    { HOST: 'localhost:9100', VALUE: 'fixture', EMPTY: '' },
  );
  assert.deepEqual(result, {
    entries: [
      { name: 'http-1', url: 'http://localhost:9100/mcp', type: 'http', headers: { Authorization: 'Bearer fixture' } },
      { name: 'sse', url: 'https://localhost:9100/sse', type: 'sse' },
      { name: 'container', command: 'npx', runtime: 'container' },
      { name: 'host', command: 'local-mcp', runtime: 'host', args: ['fixture'], env: { X: '' } },
      { name: 'image', image: 'example/mcp:1', args: ['--flag=fixture'], env: { X: 'fixture' } },
    ],
    errors: [],
    warnings: [],
  });
});

test('keeps valid entries alongside errors without exposing substitutions', () => {
  const result = parseMcpConfig(
    config({
      good: { url: 'https://example.test/mcp' },
      mixed: { url: 'https://example.test/mcp', command: 'npx' },
      missing: { command: 'npx', args: ['${KNOWN}', '${MISSING}'] },
      'Invalid-name': { image: 'example/mcp:1' },
      'bad-url': { url: '${KNOWN}' },
      'bad-field': { image: 'example/mcp:1', runtime: 'host' },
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

test('suggests an image entry without resolving references', () => {
  const { errors } = parseMcpConfig(
    config({
      github: { command: 'docker', args: ['run', '-i', '--rm', '-e', 'TOKEN', 'example/mcp:1', '--stdio'] },
    }),
    { TOKEN: 'fixture-private-value' },
  );
  const message = errors[0]!.message;
  assert.match(message, /image entry/);
  assert.deepEqual(JSON.parse(message.slice(message.indexOf('{'))), {
    image: 'example/mcp:1',
    args: ['--stdio'],
    env: { TOKEN: '${TOKEN}' },
  });
  assert.doesNotMatch(message, /fixture-private-value/);
});

test('names unsupported Docker flags and never echoes an inline env value', () => {
  const { errors } = parseMcpConfig(
    config({
      mount: { command: 'docker', args: ['run', '-v', '/private/path:/mnt', 'example/mcp:1'] },
      env: { command: 'docker', args: ['run', '-e', 'TOKEN=fixture-private-value', 'example/mcp:1'] },
    }),
    {},
  );
  assert.match(errors[0]!.message, /-v.*not allowed/);
  assert.match(errors[1]!.message, /-e NAME=value.*not allowed/);
  assert.doesNotMatch(JSON.stringify(errors), /fixture-private-value|\/private\/path/);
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
