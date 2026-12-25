import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('./main.ts', import.meta.url));

/** Isolate the CLI from real Relay data and clean up after the test. */
async function dataDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'relay-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Run the CLI within the test deadline and return its observable result. */
function relay(dir: string, args: string[], expectedStatus = 0) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    env: { DATA_DIR: dir },
    timeout: 5_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, expectedStatus, result.stderr);
  if (expectedStatus === 0) {
    assert.equal(result.stderr, '');
  } else {
    assert.equal(result.stdout, '');
  }
  return result;
}

test('shows the new commands in help and lists an empty store', async (t) => {
  const dir = await dataDir(t);
  const { stdout } = relay(dir, ['--help']);
  assert.match(stdout, /relay approve <mcp> <host:port>/);
  assert.match(stdout, /relay revoke <mcp> <host:port>/);
  assert.match(stdout, /relay approvals/);
  assert.match(relay(dir, ['approve', '--help']).stdout, /Usage: relay/);
  assert.match(relay(dir, ['approvals']).stdout, /no private address approvals/i);
  assert.deepEqual(JSON.parse(relay(dir, ['approvals', '--json']).stdout), []);
});

test('approves, deduplicates, lists and revokes addresses without a config file', async (t) => {
  const dir = await dataDir(t);
  const address = 'host.docker.internal:3000';
  const mcp = 'grafana';
  assert.equal(
    relay(dir, ['approve', mcp, address]).stdout.trim(),
    'Approved. "grafana" can now reach host.docker.internal:3000. It restarts in a few seconds.',
  );
  assert.deepEqual(JSON.parse(relay(dir, ['approve', mcp, address, '--json']).stdout), {
    mcp,
    address,
    approved: true,
  });
  const other = { mcp: 'other', address: '10.0.0.1:6432' };
  relay(dir, ['approve', other.mcp, other.address]);
  const { stdout } = relay(dir, ['approvals']);
  assert.match(stdout, /mcp.*address/);
  assert.match(stdout, /grafana.*host\.docker\.internal:3847/);
  assert.deepEqual(JSON.parse(relay(dir, ['approvals', '--json']).stdout), [{ mcp, address }, other]);
  assert.deepEqual(JSON.parse(relay(dir, ['revoke', mcp, address, '--json']).stdout), { mcp, address, removed: true });
  assert.deepEqual(JSON.parse(relay(dir, ['revoke', mcp, address, '--json']).stdout), { mcp, address, removed: false });
  assert.match(relay(dir, ['revoke', other.mcp, other.address]).stdout, /Revoked.*other/);
  assert.match(relay(dir, ['revoke', other.mcp, other.address]).stdout, /No approval.*other/);
  assert.deepEqual(JSON.parse(relay(dir, ['approvals', '--json']).stdout), []);
});

test('returns exit code 1 with useful errors and never overwrites a broken file', async (t) => {
  const dir = await dataDir(t);
  const file = join(dir, 'approvals.json');
  const examples: [string[], RegExp][] = [
    [['approve', 'grafana'], /Usage: relay approve/],
    [['approve', 'Grafana', '10.0.0.1:80'], /MCP name/],
    [['approve', 'grafana', 'example.com:80'], /IPv4/],
    [['approve', 'grafana', '8.8.8.8:80'], /does not need approval/],
    [['revoke', 'grafana', '169.254.169.254:80'], /cloud metadata/],
    [['revoke', 'grafana', '10.0.0.1:80', 'extra'], /Usage: relay revoke/],
    [['approvals', 'extra', '--json'], /Usage: relay approvals/],
  ];
  for (const [args, reason] of examples) {
    assert.match(relay(dir, args, 1).stderr, reason);
  }
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
  await writeFile(file, '{broken');
  for (const args of [['approvals'], ['approve', 'grafana', '10.0.0.1:80'], ['revoke', 'grafana', '10.0.0.1:80']]) {
    assert.match(relay(dir, args, 1).stderr, /approvals\.json is damaged/);
  }
  assert.equal(await readFile(file, 'utf8'), '{broken');
});

test('logs local CLI outcomes with request IDs without recording invalid argument contents', async (t) => {
  const dir = await dataDir(t);
  const logs = join(dir, 'logs');
  relay(dir, ['approvals', '--json']);
  relay(dir, ['approve', 'grafana', 'private-fixture:80'], 1);
  const entries = (await Promise.all((await readdir(logs)).map((file) => readFile(join(logs, file), 'utf8')))).flatMap(
    (text) =>
      text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  );
  assert.deepEqual(entries.map(({ event }) => event).sort(), [
    'approval_cli_completed',
    'approval_cli_failed',
    'approval_cli_started',
    'approval_cli_started',
  ]);
  assert.ok(entries.every(({ actor, requestId }) => actor === 'local CLI' && requestId));
  assert.equal(new Set(entries.map(({ requestId }) => requestId)).size, 2);
  assert.doesNotMatch(JSON.stringify(entries), /private-fixture/);
});

test('runner CLI leaves the token only in pair output and refuses to replace damaged state', async (t) => {
  const dir = await dataDir(t);
  const path = join(dir, 'runner.json');
  const notPaired = { status: 'not_paired' };
  assert.deepEqual(JSON.parse(relay(dir, ['runner', 'status', '--json']).stdout), notPaired);
  const text = relay(dir, ['runner', 'pair']).stdout;
  assert.ok(text.includes('Run on the host: sudo relay-host pair'));
  const { token, expiresAt, nextStep } = JSON.parse(relay(dir, ['runner', 'pair', '--json']).stdout);
  assert.ok(/^host_[\w-]{43}\.[\w-]{43}$/.test(token));
  assert.ok(Date.parse(expiresAt) > Date.now());
  assert.equal(nextStep, 'Run on the host: sudo relay-host pair');
  assert.ok(!(await readFile(path, 'utf8')).includes(token));
  assert.deepEqual(JSON.parse(relay(dir, ['runner', 'status', '--json']).stdout), notPaired);
  assert.deepEqual(JSON.parse(relay(dir, ['runner', 'unpair', '--json']).stdout), notPaired);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).pairing, null);
  await writeFile(path, '{broken');
  for (const command of ['pair', 'status', 'unpair']) {
    assert.match(relay(dir, ['runner', command], 1).stderr, /runner\.json is damaged/);
  }
  assert.equal(await readFile(path, 'utf8'), '{broken');
});
