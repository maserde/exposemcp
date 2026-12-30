import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { CloudflareApi } from '@exposemcp/hub/integrations/cloudflare/cloudflare-api.ts';
import { API_TOKEN, startFakeCloudflare } from '@exposemcp/hub/testing/fake-cloudflare.ts';
import Cloudflare from 'cloudflare';
import { deleteTunnel } from './cloudflare.ts';

const HOSTNAMES = ['dev-hub.example.com', 'mcp-dev-one.example.com'];

/** Creates the tunnel to delete, with two records, and one record of another tunnel. */
async function setup(t: TestContext) {
  const { baseUrl, state } = await startFakeCloudflare(t);
  const zone = { id: 'zone_1', name: 'example.com', accountId: 'account_1' };
  const api = new CloudflareApi({ apiToken: API_TOKEN, baseUrl });
  const client = new Cloudflare({ apiToken: API_TOKEN, baseURL: baseUrl });

  const tunnelId = await api.tunnels(zone.accountId).create('exposemcp-dev');
  for (const hostname of HOSTNAMES) {
    await api.dnsRecords(zone, tunnelId).create(hostname);
  }
  await api.dnsRecords(zone, 'real-tunnel').create('hub.example.com');

  return { state, tunnelId, access: { api, client, zone } };
}

test('deletes a tunnel with all its records, and no record of another tunnel', async (t) => {
  const { state, tunnelId, access } = await setup(t);

  await deleteTunnel(access, tunnelId, HOSTNAMES);

  assert.deepEqual(
    state.records.map(({ name }) => name),
    ['hub.example.com'],
  );
  assert.ok(state.tunnels[0]?.deleted_at);
});

test('keeps the tunnel when Cloudflare hides its records, so the next try can find them', async (t) => {
  const { state, tunnelId, access } = await setup(t);
  const { records } = state;
  let requests = 0;
  Object.defineProperty(state, 'records', {
    configurable: true,
    get: () => {
      requests += 1;
      return requests === 1 ? [] : records;
    },
  });

  await assert.rejects(deleteTunnel(access, tunnelId, HOSTNAMES), /still has the DNS record dev-hub\.example\.com/);
  assert.equal(state.tunnels[0]?.deleted_at, null);

  await deleteTunnel(access, tunnelId, HOSTNAMES);
  assert.ok(state.tunnels[0]?.deleted_at);
  assert.equal(records.length, 1);
});
