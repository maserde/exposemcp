import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_TOKEN, startFakeCloudflare, TUNNEL_TOKEN } from '@exposemcp/hub/testing/fake-cloudflare.ts';
import { BadRequestError, InternalServerError, PermissionDeniedError } from 'cloudflare';
import pino from 'pino';
import { CloudflareApi } from './cloudflare-api.ts';

const zone = { id: 'zone_1', name: 'example.com', accountId: 'account_1' };
const hostname = 'tool.example.com';
const tunnelPath = `/client/v4/accounts/${zone.accountId}/cfd_tunnel`;
const dnsPath = `/client/v4/zones/${zone.id}/dns_records`;
const ingress = [{ service: 'http://hub:8080' }];

test('findZone prefers the longest visible zone and returns null when none is visible', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const api = new CloudflareApi({ apiToken: API_TOKEN, baseUrl });
  state.zones.push({ id: zone.id, name: zone.name, account: { id: zone.accountId } });
  const child = { id: 'zone_2', name: 'mcp.example.com', accountId: 'account_2' };
  state.zones.push({ id: child.id, name: child.name, account: { id: child.accountId } });

  assert.deepEqual(await api.findZone('tool.mcp.example.com'), child);
  assert.deepEqual(await api.findZone('tool.other.example.com'), zone);
  assert.deepEqual(await api.findZone('example.com'), zone);
  assert.equal(await api.findZone('tool.missing.net'), null);
});

test('creates a remotely managed tunnel, reads its configuration and token, and deletes only the tunnel', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const api = new CloudflareApi({ apiToken: API_TOKEN, baseUrl });
  const tunnels = api.tunnels(zone.accountId);
  assert.equal(await tunnels.find('hub'), null);

  const id = await tunnels.create('hub');
  assert.equal(state.tunnels[0]?.config_src, 'cloudflare');
  assert.deepEqual(state.configurations.get(id), { ingress });
  assert.deepEqual(await tunnels.find('hub'), { id, name: 'hub', matches: true });
  const token = await api.tunnelToken(zone.accountId, id);
  assert.ok(token === TUNNEL_TOKEN, 'The adapter must return the tunnel token unchanged');
  assert.deepEqual(state.requests.at(-1), { method: 'GET', path: `${tunnelPath}/${id}/token` });

  state.records.push({ id: 'dns_1', name: hostname, type: 'CNAME', content: `${id}.cfargotunnel.com`, proxied: true });
  await tunnels.delete(id);
  assert.deepEqual(state.requests.at(-1), { method: 'DELETE', path: `${tunnelPath}/${id}` });
  assert.equal(state.records.length, 1);
  assert.equal(await tunnels.find('hub'), null);
  await tunnels.delete(id);
});

test('ignores deleted and loosely matched tunnels across pages and reports missing or different ingress', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const tunnels = new CloudflareApi({ apiToken: API_TOKEN, baseUrl }).tunnels(zone.accountId);
  state.tunnels.push(
    { id: 'deleted', name: 'hub', deleted_at: '2026-12-25T00:00:00Z' },
    { id: 'similar', name: 'hub-other', deleted_at: null },
    { id: 'active', name: 'hub', deleted_at: null },
  );
  assert.deepEqual(await tunnels.find('hub'), { id: 'active', name: 'hub', matches: false });
  assert.equal(state.requests.filter(({ path }) => path === tunnelPath).length, 4);

  state.configurations.set('active', { ingress: [{ service: 'http://hub:8080', hostname }] });
  assert.deepEqual(await tunnels.find('hub'), { id: 'active', name: 'hub', matches: false });
  state.configurations.set('active', { ingress });
  assert.deepEqual(await tunnels.find('hub'), { id: 'active', name: 'hub', matches: true });
});

test('creates, finds and deletes a proxied CNAME with automatic TTL without disturbing other records', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const records = new CloudflareApi({ apiToken: API_TOKEN, baseUrl }).dnsRecords(zone, 'tunnel_1');
  state.records.push({ id: 'txt', name: hostname, type: 'TXT', content: 'verification' });
  assert.equal(await records.find(hostname), null);

  const id = await records.create(hostname);
  assert.deepEqual(state.records[1], {
    id,
    name: hostname,
    type: 'CNAME',
    content: 'tunnel_1.cfargotunnel.com',
    proxied: true,
    ttl: 1,
    comment: 'Created by ExposeMCP',
  });
  assert.deepEqual(await records.find(hostname), { id, name: hostname, matches: true });
  await assert.rejects(records.create(hostname), BadRequestError);
  await records.delete(id);
  await records.delete(id);
  assert.equal(await records.find(hostname), null);
  assert.equal(state.records.length, 1);
});

test('a foreign A record on a later page takes precedence over a matching CNAME', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const records = new CloudflareApi({ apiToken: API_TOKEN, baseUrl }).dnsRecords(zone, 'tunnel_1');
  state.records.push(
    { id: 'ours', name: hostname, type: 'CNAME', content: 'tunnel_1.cfargotunnel.com', proxied: true },
    { id: 'foreign', name: hostname, type: 'A', content: '192.0.2.1' },
  );
  assert.deepEqual(await records.find(hostname), { id: 'foreign', name: hostname, matches: false });
  assert.ok(state.requests.filter(({ path }) => path === dnsPath).length > 1);
});

test('403 passes through without exposing the API token in the Pino error serializer', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const api = new CloudflareApi({ apiToken: API_TOKEN, baseUrl });
  const path = `${dnsPath}/foreign`;
  state.failNext = { method: 'DELETE', path, status: 403 };

  await assert.rejects(api.dnsRecords(zone, 'tunnel_1').delete('foreign'), (error) => {
    assert.ok(error instanceof PermissionDeniedError);
    assert.equal(error.status, 403);
    const serialized = JSON.stringify(pino.stdSerializers.errWithCause(error));
    assert.ok(!serialized.includes(API_TOKEN), 'Serialized error must not contain the API token');
    return true;
  });
  assert.deepEqual(state.requests, [{ method: 'DELETE', path }]);
});

test('failed tunnel and DNS creates are not retried', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const api = new CloudflareApi({ apiToken: API_TOKEN, baseUrl });
  state.failNext = { method: 'POST', path: tunnelPath, status: 500 };
  await assert.rejects(api.tunnels(zone.accountId).create('hub'), InternalServerError);
  state.failNext = { method: 'POST', path: dnsPath, status: 500 };
  await assert.rejects(api.dnsRecords(zone, 'tunnel_1').create(hostname), InternalServerError);
  assert.deepEqual(state.requests, [
    { method: 'POST', path: tunnelPath },
    { method: 'POST', path: dnsPath },
  ]);
});

test('leaves a tunnel in place and passes the error on when configuration fails', async (t) => {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const tunnels = new CloudflareApi({ apiToken: API_TOKEN, baseUrl }).tunnels(zone.accountId);
  state.failNext = { method: 'PUT', path: `${tunnelPath}/tunnel_1/configurations`, status: 403 };
  await assert.rejects(tunnels.create('hub'), PermissionDeniedError);
  assert.ok(state.requests.every(({ method }) => method !== 'DELETE'));
  assert.deepEqual(await tunnels.find('hub'), { id: 'tunnel_1', name: 'hub', matches: false });
});
