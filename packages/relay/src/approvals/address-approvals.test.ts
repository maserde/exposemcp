import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { approveAddress, parseAddress, readApprovals, revokeAddress } from './address-approvals.ts';

/** Give each test an isolated file with automatic cleanup. */
async function approvalFile(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'relay-approvals-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'approvals.json');
}

test('accepts the special host and exact private IPv4 addresses and ports', () => {
  for (const host of [
    'host.docker.internal',
    '10.0.0.0',
    '172.16.0.0',
    '172.31.255.255',
    '192.168.0.0',
    '100.64.0.0',
    '100.127.255.255',
  ]) {
    assert.deepEqual(parseAddress(`${host}:1`), { host, port: 1 });
    assert.deepEqual(parseAddress(`${host}:65535`), { host, port: 65535 });
  }
});

test('explains why disallowed, public and malformed addresses cannot be approved', () => {
  const examples: [string, RegExp][] = [
    ['0.255.255.255:80', /0\.0\.0\.0\/8/i],
    ['127.0.0.2:80', /loopback/i],
    ['239.255.255.255:80', /multicast/i],
    ['169.254.169.254:80', /cloud metadata/i],
    ['8.8.8.8:80', /public.*does not need approval/i],
    ['172.32.0.0:80', /does not need approval/i],
    ['100.128.0.0:80', /does not need approval/i],
    ['grafana.internal:80', /IPv4.*host\.docker\.internal/i],
    ['[::1]:80', /IPv4.*host\.docker\.internal/i],
    ['::ffff:10.0.0.1:80', /IPv4.*host\.docker\.internal/i],
    ['10.0.0.01:80', /IPv4/i],
    ['10.0.0.0/8:80', /IPv4/i],
    ['10.0.0.1', /host:port/i],
    ['10.0.0.1:0', /port.*65535/i],
    ['10.0.0.1:65536', /port.*65535/i],
    ['10.0.0.1:80-81', /port/i],
    ['10.0.0.1:8e1', /port/i],
    ['10.0.0.1:+80', /port/i],
    ['10.0.0.1:80\n', /port/i],
  ];
  for (const [text, reason] of examples) {
    assert.throws(() => parseAddress(text), reason, text);
  }
});

test('stores owner-only approvals, preserves sequential additions and revokes only exact matches', async (t) => {
  const file = await approvalFile(t);
  const address = { host: 'host.docker.internal', port: 3847 };
  const other = { host: 'host.docker.internal', port: 3848 };
  assert.deepEqual(await readApprovals(file), { addresses: {} });
  assert.equal(await revokeAddress(file, 'grafana', address), false);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  await approveAddress(file, 'grafana', address);
  await approveAddress(file, 'grafana', other);
  await approveAddress(file, 'constructor', address);
  await approveAddress(file, 'grafana', address);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await readApprovals(file), { addresses: { grafana: [address, other], constructor: [address] } });
  assert.equal(await revokeAddress(file, 'grafana', address), true);
  assert.equal(await revokeAddress(file, 'grafana', address), false);
  assert.equal(await revokeAddress(file, 'constructor', address), true);
  assert.deepEqual(await readApprovals(file), { addresses: { grafana: [other] } });
  await writeFile(file, '{"addresses":{}}');
  assert.deepEqual(await readApprovals(file), { addresses: {} });
});

test('rejects invalid arguments even when calling the store directly', async (t) => {
  const file = await approvalFile(t);
  const address = { host: '10.0.0.1', port: 80 };
  await assert.rejects(approveAddress(file, '-grafana', address), /MCP name/);
  await assert.rejects(revokeAddress(file, 'Grafana', address), /MCP name/);
  await assert.rejects(approveAddress(file, 'grafana', { ...address, port: 0 }), /port/i);
  await assert.rejects(revokeAddress(file, 'grafana', { host: '127.0.0.1', port: 80 }), /loopback/i);
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test('fails closed and never overwrites invalid JSON or invalid stored approvals', async (t) => {
  const file = await approvalFile(t);
  const fixtures = [
    '{',
    '{}',
    '{"addresses":[]}',
    '{"addresses":{"BAD":[]}}',
    '{"addresses":{"__proto__":[]}}',
    '{"addresses":{"grafana":[{"host":"example.com","port":80}]}}',
    '{"addresses":{"grafana":[{"host":"127.0.0.1","port":80}]}}',
    '{"addresses":{"grafana":[{"host":"10.0.0.1","port":"80"}]}}',
    '{"addresses":{"grafana":[{"host":"10.0.0.1","port":80},{"host":"10.0.0.1","port":80}]}}',
  ];
  for (const text of fixtures) {
    await writeFile(file, text);
    const address = { host: '10.0.0.1', port: 80 };
    await assert.rejects(readApprovals(file), { message: `The file ${file} is damaged` });
    await assert.rejects(approveAddress(file, 'grafana', address), /approvals\.json is damaged/);
    await assert.rejects(revokeAddress(file, 'grafana', address), /approvals\.json is damaged/);
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

test('does not record more approvals than the Launcher accepts', async (t) => {
  const file = await approvalFile(t);
  const addresses = Array.from({ length: 50 }, (_, index) => ({ host: '10.0.0.1', port: index + 1 }));
  await writeFile(file, JSON.stringify({ addresses: { grafana: addresses } }));
  await approveAddress(file, 'grafana', { host: '10.0.0.1', port: 50 });
  await assert.rejects(approveAddress(file, 'grafana', { host: '10.0.0.1', port: 51 }), /Launcher limit/);
  assert.deepEqual(await readApprovals(file), { addresses: { grafana: addresses } });
});
