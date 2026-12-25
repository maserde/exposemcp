import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HostLaunch } from '@mcp-platform/shared';
import pino from 'pino';
import { type Approval, ApprovalStore, RequestStore, toProgram } from './approvals.ts';
import { runnerPaths } from './paths.ts';
import { createPrepare } from './prepare-launch.ts';

const launch: HostLaunch = {
  mcp: 'terminal',
  command: 'npx',
  args: ['-y', '@wonderwhy-er/desktop-commander@0.3.9'],
  env: { B: '2', A: 'secret-value' },
};

async function setup(t: TestContext, uid = process.getuid!()) {
  const base = await mkdtemp(join(tmpdir(), 'runner-'));
  t.after(() => rm(base, { recursive: true }));
  const paths = runnerPaths(base);
  await Promise.all([mkdir(paths.data), mkdir(paths.homes)]);
  const logs: string[] = [];
  const [approvals, requests] = [new ApprovalStore(paths.approvals), new RequestStore(paths.requests)];
  const checks: [number, number[]][] = [];
  const firewall = { ensure: async (user: { uid: number }, ports: number[]) => void checks.push([user.uid, ports]) };
  const prepare = createPrepare({
    firewall,
    paths,
    approvals,
    requests,
    logger: pino({}, { write: (line: string) => void logs.push(line) }),
    findUser: async (name) => ({ name, uid, gid: process.getgid!(), home: `/home/${name}` }),
  });
  const approve = (change: Partial<Approval> = {}) =>
    approvals.set('terminal', { ...toProgram(launch), user: null, folders: [], ports: [], approvedAt: '', ...change });
  return { paths, approvals, requests, prepare, approve, logs, checks, firewall };
}

test('starts nothing without an approval, and saves the request without secrets', async (t) => {
  const { prepare, requests, paths, logs } = await setup(t);
  await assert.rejects(
    prepare(launch),
    /"terminal" needs an approval on the host\. Run: sudo .*relay-host approve terminal/,
  );
  assert.deepEqual((await requests.all()).terminal, toProgram(launch));
  assert.deepEqual((await requests.all()).terminal?.envNames, ['A', 'B']);
  assert.equal((await readFile(paths.requests, 'utf8')).includes('secret-value'), false);
  assert.equal(logs.join('').includes('secret-value'), false);
});

test('an approval is only for exactly this program (BE-05)', async (t) => {
  const { prepare, approve, approvals } = await setup(t);
  await approve();
  const { file, args, env, cwd } = await prepare({ ...launch, env: { A: 'secret-value', B: '2' } });
  assert.match(file, /\/node\/bin\/npx$/);
  assert.deepEqual(args, launch.args);
  assert.equal(env.A, 'secret-value');
  assert.match(cwd, /\/homes\/terminal$/);
  assert.equal(env.HOME, cwd);
  for (const change of [
    { command: '/bin/sh' },
    { args: ['-y', '@wonderwhy-er/desktop-commander@0.4.0'] },
    { args: [...launch.args, '--more'] },
    { env: { ...launch.env, A: 'other' } },
    { env: { ...launch.env, NODE_OPTIONS: '--import=/tmp/x.mjs' } },
    { env: {} },
  ]) {
    await assert.rejects(prepare({ ...launch, ...change }), /has changed and needs a new approval/);
  }
  await assert.rejects(prepare({ ...launch, mcp: 'other' }), /"other" needs an approval/);
  await assert.rejects(prepare({ ...launch, mcp: 'constructor' }), /"constructor" needs an approval/);
  await approvals.delete('terminal');
  await assert.rejects(prepare(launch), /needs an approval/);
});

test('uses the chosen user and its home, but never root', async (t) => {
  const { prepare, approve } = await setup(t);
  await approve({ user: 'me' });
  const { cwd, env } = await prepare(launch);
  assert.deepEqual([cwd, env.HOME, env.USER], ['/home/me', '/home/me', 'me']);
  const root = await setup(t, 0);
  await root.approve({ user: 'root' });
  await assert.rejects(root.prepare(launch), /is not allowed/);
});

test('needs the full path of other programs', async (t) => {
  const { prepare } = await setup(t);
  await assert.rejects(prepare({ ...launch, command: 'uvx' }), /full path of "uvx"/);
  await assert.rejects(prepare({ ...launch, command: './run' }), /full path/);
});

test('several requests at the same time are all saved', async (t) => {
  const { prepare, requests } = await setup(t);
  await Promise.allSettled(Array.from({ length: 20 }, (_, i) => prepare({ ...launch, mcp: `mcp-${i}` })));
  assert.equal(Object.keys(await requests.all()).length, 20);
});

test('the request is always the program that the Relay wants now, also after a change back', async (t) => {
  const { prepare, approve, requests, logs } = await setup(t);
  await approve();
  const other = { ...launch, args: ['-y', '@wonderwhy-er/desktop-commander@0.4.0'] };
  await assert.rejects(prepare(other), /needs a new approval/);
  await assert.rejects(prepare(other), /needs a new approval/);
  assert.equal(logs.length, 1, 'a repeated request is logged once');
  await prepare(launch);
  assert.deepEqual((await requests.all()).terminal, toProgram(launch));
});

test('checks the firewall before every start of the separate user, and does not start without it (BE-51)', async (t) => {
  const { prepare, approve, approvals, checks, firewall } = await setup(t);
  await approve({ ports: [5432, 80] });
  await approvals.set('other', { ...(await approvals.all()).terminal!, ports: [80, 3306] });
  await prepare(launch);
  assert.deepEqual(checks, [[process.getuid!(), [80, 3306, 5432]]]);
  firewall.ensure = async () => {
    throw new Error('not blocked');
  };
  await assert.rejects(prepare(launch), /not blocked/);
  await approve({ user: 'me' });
  await prepare(launch);
});
