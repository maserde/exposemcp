import assert from 'node:assert/strict';
import type { SpawnSyncReturns } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

interface RelayCliFixture {
  dir: string;
  relay: (...args: string[]) => SpawnSyncReturns<string>;
}

const cliPath = fileURLToPath(new URL('./main.ts', import.meta.url));

/** Runs the CLI with its own data folder. The real Relay of this machine is never touched. */
async function setup(t: TestContext): Promise<RelayCliFixture> {
  const parent = await mkdtemp(join(tmpdir(), 'relay-cli-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'data');
  const relay = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, [cliPath, ...args], {
      encoding: 'utf8',
      env: { ...process.env, DATA_DIR: dir },
      input: 'token\n',
      timeout: 5_000,
    });
  return { dir, relay };
}

test('shows the help, and fails for an unknown command', async (t) => {
  const { dir, relay } = await setup(t);
  const help = relay('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /^Usage: npx @exposemcp\/relay/);
  assert.ok(help.stdout.includes(join(dir, 'mcp.json')));
  assert.equal(relay('unknown').status, 1);
});

test('does not pair before the owner accepted the risks', async (t) => {
  const { dir, relay } = await setup(t);
  const { status, stderr } = relay('pair', 'https://hub.example.com');
  assert.equal(status, 1);
  assert.match(stderr, /runs as your user/);
  assert.match(stderr, /Nothing was changed\. Add --accept-risks/);
  await assert.rejects(access(dir));
});

test('shows the status of a Relay that is not paired', async (t) => {
  const { relay } = await setup(t);
  assert.equal(JSON.parse(relay('status', '--json').stdout).status, 'not_paired');
});
