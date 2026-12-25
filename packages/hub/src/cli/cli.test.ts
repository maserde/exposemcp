import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';

const file = (path: string) => new URL(path, import.meta.url).pathname;

async function setup(t: TestContext) {
  // A short path, because the address of a local socket is limited to about 100 characters.
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'hub-'));
  t.after(() => rm(dir, { recursive: true }));
  const env = { ...process.env, DATA_DIR: dir };
  const start = async (port: number) => {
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
  const hub = (...args: string[]) =>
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
  assert.match((await hub('identity', 'create')).stderr, /still has its key/);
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
