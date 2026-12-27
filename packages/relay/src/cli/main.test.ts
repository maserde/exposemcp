import assert from 'node:assert/strict';
import type { SpawnSyncReturns } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createKeyPair, createPrivateFile } from '@exposemcp/shared';

interface RelayCliFixture {
  dir: string;
  relay: (...args: string[]) => SpawnSyncReturns<string>;
  answer: (input: string, ...args: string[]) => SpawnSyncReturns<string>;
}

const cliPath = fileURLToPath(new URL('./main.ts', import.meta.url));
const serviceStub = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from 'node:module';
  const service = 'data:text/javascript,' + encodeURIComponent(\`
    export const loginServiceState = async () => 'stopped';
    export const startLoginService = async () => { throw new Error('Unexpected service start'); };
    export const stopLoginService = async () => { throw new Error('Unexpected service stop'); };
  \`);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(specifier === '@exposemcp/relay/service/login-service.ts' ? service : specifier, context);
    },
  });
`)}`;
const ttyStub = `data:text/javascript,${encodeURIComponent("Object.defineProperty(process.stdin, 'isTTY', { value: true });")}`;

/** Runs the CLI with its own data folder. The real Relay of this machine is never touched. */
async function setup(t: TestContext): Promise<RelayCliFixture> {
  const parent = await mkdtemp(join(tmpdir(), 'relay-cli-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'data');
  const invoke = (input: string, tty: boolean, args: string[]): SpawnSyncReturns<string> =>
    spawnSync(process.execPath, ['--import', serviceStub, ...(tty ? ['--import', ttyStub] : []), cliPath, ...args], {
      encoding: 'utf8',
      env: { ...process.env, DATA_DIR: dir },
      input,
      timeout: 5_000,
    });
  return {
    dir,
    relay: (...args) => invoke('token\n', false, args),
    answer: (input, ...args) => invoke(`${input}\n`, true, args),
  };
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

/** Writes a synthetic legacy pairing and returns its path. */
async function pairFixture(dir: string): Promise<string> {
  await mkdir(dir);
  const file = join(dir, 'relay.json');
  await createPrivateFile(file, {
    hubUrl: 'https://hub.example.com',
    relayId: 'rly_test',
    keyPair: await createKeyPair(),
    hubPublicKey: (await createKeyPair()).publicKey,
  });
  return file;
}

test('reads a legacy management level and displays the level in status', async (t) => {
  const { dir, relay } = await setup(t);
  const file = await pairFixture(dir);
  const before = await readFile(file, 'utf8');
  assert.match(relay('management').stdout, /Management level: off/);
  assert.deepEqual(JSON.parse(relay('management', '--json').stdout), { managementLevel: 'off' });
  assert.equal(await readFile(file, 'utf8'), before);
  assert.match(relay('--help').stdout, /Pairing again sets management to off/);

  const set = relay('management', 'url', '--accept-risks');
  assert.equal(set.status, 0, set.stderr);
  assert.match(set.stdout, /Management level: url.*applies it in a few seconds/);
  assert.match(relay('status').stdout, /Management level: url/);
  assert.deepEqual(JSON.parse(relay('status', '--json').stdout), {
    service: 'stopped',
    status: 'paired',
    hubUrl: 'https://hub.example.com',
    relayId: 'rly_test',
    managementLevel: 'url',
  });
});

test('requires consent to raise the management level and not to lower or keep it', async (t) => {
  const { dir, relay, answer } = await setup(t);
  const file = await pairFixture(dir);
  const before = await readFile(file, 'utf8');
  const noTerminal = relay('management', 'url');
  assert.equal(noTerminal.status, 1);
  assert.match(noTerminal.stderr, /connect to addresses in its network/);
  assert.match(noTerminal.stderr, /cannot run programs/);
  assert.match(noTerminal.stderr, /Nothing was changed\. Add --accept-risks if you accept this\./);
  assert.equal(await readFile(file, 'utf8'), before);

  const no = answer('no', 'management', 'all');
  assert.equal(no.status, 1);
  const [warning] = no.stderr.split('Type "yes"');
  assert.ok(warning);
  assert.match(warning, /add, change and remove all MCPs, including those that run a command/);
  assert.match(warning, /reach addresses in the Relay's network/);
  assert.match(no.stderr, /owner's login can run programs as your user/);
  assert.match(no.stderr, /Encryption of secrets does not prevent this/);
  assert.match(no.stderr, /Type "yes"/);
  assert.match(no.stderr, /Nothing was changed\./);
  assert.equal(await readFile(file, 'utf8'), before);

  const yes = answer('yes', 'management', 'url', '--json');
  assert.equal(yes.status, 0, yes.stderr);
  assert.match(yes.stderr, /Type "yes"/);
  assert.deepEqual(JSON.parse(yes.stdout), { managementLevel: 'url' });
  const raised = relay('management', 'all', '--accept-risks', '--json');
  assert.equal(raised.status, 0, raised.stderr);
  assert.equal(raised.stderr, '');
  assert.deepEqual(JSON.parse(raised.stdout), { managementLevel: 'all' });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).managementLevel, 'all');
  for (const level of ['url', 'url', 'off']) {
    const result = relay('management', level, '--json');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), { managementLevel: level });
    assert.equal(JSON.parse(await readFile(file, 'utf8')).managementLevel, level);
  }
});

test('refuses invalid management arguments without changing the pairing file', async (t) => {
  const { dir, relay } = await setup(t);
  const file = await pairFixture(dir);
  const before = await readFile(file, 'utf8');
  for (const args of [['everything'], ['url', 'all'], ['']]) {
    const result = relay('management', ...args, '--accept-risks');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /off, url or all/);
    assert.equal(await readFile(file, 'utf8'), before);
  }
});

test('refuses management before any prompt when the Relay is not paired', async (t) => {
  const { dir, relay } = await setup(t);
  for (const args of [[], ['all'], ['all', '--accept-risks']]) {
    const result = relay('management', ...args);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), 'This Relay is not paired.');
    await assert.rejects(access(dir), { code: 'ENOENT' });
  }
});
