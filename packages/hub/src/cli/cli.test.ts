import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';

interface StartedHub {
  child: ChildProcessWithoutNullStreams;
  output: string;
}
interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}
interface CliFixture {
  dir: string;
  start: (port: number) => Promise<StartedHub>;
  hub: (...args: string[]) => Promise<CliResult>;
}

const file = (path: string): string => new URL(path, import.meta.url).pathname;

async function setup(t: TestContext): Promise<CliFixture> {
  // A short path, because the address of a local socket is limited to about 100 characters.
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'hub-'));
  t.after(() => rm(dir, { recursive: true }));
  const env = { ...process.env, DATA_DIR: dir };
  const start = async (port: number): Promise<StartedHub> => {
    const child = spawn(process.execPath, [file('../main.ts')], { env: { ...env, PORT: String(port) } });
    t.after(() => child.kill('SIGKILL'));
    const output = await new Promise<string>((resolve) => {
      let text = '';
      child.stdout.on('data', (part) => {
        text += part;
        if (/hub_started|hub_start_failed/.test(text)) {
          resolve(text);
        }
      });
    });
    return { child, output };
  };
  const hub = (...args: string[]): Promise<CliResult> =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, [file('./main.ts'), ...args], { env }, (error, stdout, stderr) =>
        resolve({ code: error ? 1 : 0, stdout, stderr }),
      );
    });
  return { dir, start, hub };
}

async function takenPort(t: TestContext): Promise<number> {
  const server = createServer().listen(0, '0.0.0.0');
  t.after(() => server.close());
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

test('manages Relays from the command line, and finds a failed request in the logs', async (t) => {
  const { dir, start, hub } = await setup(t);
  assert.match((await hub('relays', 'list')).stderr, /The Hub is not running/);
  const { child } = await start(0);
  const { stdout } = await hub('relays', 'create', 'home', '--json');
  assert.match(JSON.parse(stdout).token, /^pair_/);
  assert.match((await hub('relays', 'list')).stdout, /^home\toffline\tnot paired/);
  const taken = await hub('relays', 'create', 'home');
  assert.equal(taken.code, 1);
  const requestId = /relay_name_taken, requestId ([\w-]+)/.exec(taken.stderr)?.[1];
  assert.match((await hub('logs', '--request', requestId!)).stdout, /http_request_failed.*already exists/);
  assert.match((await hub('identity', 'create')).stderr, /still has its key.+If the key was stolen, do not rotate it/);
  child.kill('SIGTERM');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  await assert.rejects(access(join(dir, 'hub.sock')));
});

test('exits with an error when the port is already in use', async (t) => {
  const { start } = await setup(t);
  const { child, output } = await start(await takenPort(t));
  assert.match(output, /EADDRINUSE/);
  if (child.exitCode === null) {
    await once(child, 'exit');
  }
  assert.equal(child.exitCode, 1);
});

test('CLI rejects unused options and extra operands before contacting the Hub', async (t) => {
  const { dir, hub } = await setup(t);
  let calls = 0;
  const server = createServer((socket) => {
    calls++;
    socket.destroy();
  }).listen(join(dir, 'hub.sock'));
  t.after(() => server.close());
  await once(server, 'listening');
  const cases = [
    [['tools', 'review', 'files', '--mcp', 'reports'], "Unknown option '--mcp' for this command"],
    [['users', 'remove', 'reader@example.com', 'extra'], "Unexpected argument 'extra' for this command"],
    [['integrations', 'set', 'cloudflare', '--username', 'unused'], "Unknown option '--username' for this command"],
    [
      ['integrations', 'set', 'workos', '--url', 'https://unused.example.com'],
      "Unknown option '--url' for this command",
    ],
    [
      ['mcps', 'expose', 'files', '--hostname', 'one.example.com', '--hostname', 'two.example.com'],
      "Use '--hostname' only once.",
    ],
  ] as const;
  for (const [args, message] of cases) {
    const result = await hub(...args);
    assert.deepEqual([result.code, result.stderr.trim()], [1, message]);
  }
  const help = await hub('users', 'remove', 'ignored-with-help', '--help', '--json');
  assert.equal(help.code, 0);
  assert.match(help.stdout, /hub users remove/);
  assert.equal(calls, 0);
});

test('offline identity creation audits exactly one completed change without key material', async (t) => {
  const { dir, hub } = await setup(t);
  assert.deepEqual(JSON.parse((await hub('identity', 'create', '--json')).stdout), { status: 'created' });
  assert.equal((await hub('identity', 'create')).code, 1);
  const lines = await readTestAudit(join(dir, 'logs'));
  assert.equal(lines.length, 1);
  const [entry] = lines;
  assert.deepEqual(
    [entry?.event, entry?.actor, entry?.resourceId, entry?.details],
    ['hub_identity_created', 'local_cli', 'hub', {}],
  );
});
