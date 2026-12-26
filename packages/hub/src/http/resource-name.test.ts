import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMcpConfig } from '../../../relay/src/config/parse-mcp-config.ts';
import { resourceName } from './schemas.ts';

test('the Hub and Relay accept the same name boundaries and keep their own error messages', (): void => {
  for (const name of ['a', '7', 'a-b', 'a'.repeat(40)]) {
    assert.equal(resourceName.parse(name), name);
    const config = parseMcpConfig(JSON.stringify({ mcpServers: { [name]: { command: 'example' } } }), {});
    assert.deepEqual(
      config.entries.map((entry) => entry.name),
      [name],
    );
    assert.deepEqual(config.errors, []);
  }
  for (const name of ['', 'a'.repeat(41), '-name', 'name-', '-', 'Name']) {
    const hub = resourceName.safeParse(name);
    assert.equal(hub.error?.issues[0]?.message, 'Use 1 to 40 lowercase letters, digits or hyphens.');
    const config = parseMcpConfig(JSON.stringify({ mcpServers: { [name]: { command: 'example' } } }), {});
    assert.deepEqual(config.entries, []);
    assert.deepEqual(config.errors, [
      {
        name,
        message:
          'MCP name must be 1 to 40 lowercase letters, digits or hyphens, and start and end with a letter or digit.',
      },
    ]);
  }
});
