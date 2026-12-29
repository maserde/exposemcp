import assert from 'node:assert/strict';
import { access, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendLogLine, createKeyPair, createPrivateFile } from '@exposemcp/shared';

import { setup } from './cli-fixture.ts';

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
  assert.match(relay('pair', '--help').stdout, /Pairing again sets management to off/);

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
  for (const [args, error] of [
    [['everything'], /off, url or all/],
    [['url', 'all'], /too many arguments/],
    [[''], /off, url or all/],
  ] as const) {
    const result = relay('management', ...args, '--accept-risks');
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert.equal(await readFile(file, 'utf8'), before);
  }
});

/** Reads the described command names in a Commander help listing. */
function listedCommands(help: string): string[] {
  const listing = help.split('\nCommands:\n')[1]?.split('\n\n')[0] ?? '';
  return Array.from(listing.matchAll(/^ {2}(\w+)(?: [^ ]+)* {2,}\S/gm), (match) => match[1]!).filter(
    (name) => name !== 'help',
  );
}

test('lists all ten commands with descriptions and scopes help to the selected level', async (t) => {
  const { dir, relay } = await setup(t);
  const root = relay();
  assert.equal(root.status, 0, root.stderr);
  assert.equal(root.stdout, relay('--help').stdout);
  assert.match(root.stdout, /^Usage: npx @exposemcp\/relay/);
  assert.ok(root.stdout.includes(join(dir, '.env')));
  assert.ok(root.stdout.includes('${GRAFANA_TOKEN}'));
  const paths = listedCommands(root.stdout).flatMap((name) => {
    if (name !== 'backup' && name !== 'identity') {
      return [name];
    }
    const group = relay(name, '--help');
    assert.equal(group.status, 0, group.stderr);
    assert.match(group.stdout, new RegExp(`^Usage: npx @exposemcp/relay ${name} `));
    return listedCommands(group.stdout).map((child) => `${name} ${child}`);
  });
  assert.deepEqual(paths.sort(), [
    'backup export',
    'backup restore',
    'identity rotate',
    'logs',
    'management',
    'pair',
    'run',
    'start',
    'status',
    'stop',
  ]);
  const pairHelp = relay('pair', '--help');
  assert.equal(pairHelp.status, 0, pairHelp.stderr);
  assert.match(pairHelp.stdout, /address\s+Address of the Hub/);
  assert.match(pairHelp.stdout, /--accept-risks\s+Accept the risks/);
  assert.match(pairHelp.stdout, /hub relays create.*hub relays pair/);
  assert.doesNotMatch(pairHelp.stdout, /--replace/);
  const restoreHelp = relay('backup', 'restore', '--help', '--json');
  assert.equal(restoreHelp.status, 0, restoreHelp.stderr);
  assert.match(restoreHelp.stdout, /file\s+Encrypted Relay export file/);
  assert.match(restoreHelp.stdout, /--replace\s+Replace existing Relay files/);
  assert.doesNotMatch(restoreHelp.stdout, /--accept-risks/);
  const startHelp = relay('start', '--help');
  assert.equal(startHelp.status, 0, startHelp.stderr);
  assert.match(startHelp.stdout, /login on macOS.*boot on Linux/);
  assert.match(startHelp.stdout, /updating Node\.js/);
  assert.match(startHelp.stdout, /npx @exposemcp\/relay@latest start/);
  await assert.rejects(access(dir), { code: 'ENOENT' });
});

test('rejects unused or malformed input before prompting or creating Relay data', async (t) => {
  const { dir, answer } = await setup(t);
  for (const [args, message] of [
    [['mangement'], /Did you mean management/],
    [['pair', 'https://hub.example.com', '--unknown'], /unknown option '--unknown'/],
    [['pair', 'https://hub.example.com', 'extra'], /too many arguments/],
    [['run', 'extra'], /too many arguments/],
    [['pair', '--accept-risks'], /missing required argument 'address'/],
    [['backup', 'restore'], /missing required argument 'file'/],
    [['management', '--replace'], /unknown option '--replace'/],
    [['start', '--accept-risks'], /unknown option '--accept-risks'/],
    [['pair', 'https://hub.example.com', '--accept-risks', '--accept-risks'], /--accept-risks.*only once/],
    [['backup', 'restore', 'fixture.age', '--replace', '--replace'], /--replace.*only once/],
    [['logs', '--request', 'one', '--request', 'two'], /--request.*only once/],
    [['logs', '--request', '--json'], /--request.*start with a dash/],
    [['logs', '--request=-one'], /--request.*start with a dash/],
    [['logs', '--request='], /non-empty ID with --request/],
    [['logs'], /--request/],
  ] as const) {
    const result = answer('no', ...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
    assert.equal(result.stderr.trimEnd().split('\n').length, 1);
    assert.doesNotMatch(result.stderr, /Type "yes"|Pairing token|password/i);
    await assert.rejects(access(dir), { code: 'ENOENT' });
  }
});

test('logs shows terminal-safe lines and keeps JSON as one array', async (t) => {
  const { dir, relay } = await setup(t);
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  const entry = {
    time: '2026-12-29T00:00:00.000Z',
    level: 'info',
    service: 'relay',
    event: 'fixture',
    message: 'one\n\u001b[31mline\u001b[0m',
    requestId: 'request-one',
    tool: 'a\tb',
  };
  appendLogLine(logDir, 'app', entry.time, JSON.stringify(entry));
  appendLogLine(logDir, 'app', entry.time, JSON.stringify({ ...entry, requestId: 'other-request' }));
  const text = relay('logs', '--request', 'request-one');
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stderr, '');
  assert.equal(text.stdout, '2026-12-29T00:00:00.000Z  info  relay  fixture  one line  tool=a b\n');
  for (const args of [
    ['--json', 'logs', '--request', 'request-one'],
    ['logs', '--request', 'request-one', '--json', '--json'],
  ]) {
    const json = relay(...args);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(json.stderr, '');
    assert.deepEqual(JSON.parse(json.stdout), [entry]);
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
