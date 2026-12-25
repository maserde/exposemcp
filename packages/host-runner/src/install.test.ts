import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProtectedFolder } from './install.ts';
import { nodeRelease } from './node-release.ts';
import { runnerPaths } from './paths.ts';
import { serviceDefinition } from './system-service.ts';

test('refuses a folder that a normal user can change', async () => {
  // The home folder on the way belongs to a normal user.
  await assert.rejects(createProtectedFolder(import.meta.dirname), /can be changed without admin rights/);
});

test('the service runs only the protected copy', () => {
  for (const platform of ['darwin', 'linux']) {
    const text = serviceDefinition(runnerPaths(), platform);
    assert.match(text, /\/opt\/mcp-platform\/node\/bin\/node/);
    assert.match(text, /\/opt\/mcp-platform\/bin\/relay-host\.mjs/);
  }
});

test('knows a checksum for each supported system', () => {
  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']) {
    assert.match(nodeRelease(platform).checksum, /^[0-9a-f]{64}$/);
  }
  assert.throws(() => nodeRelease('win32-x64'), /does not support/);
});
