import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { CloudflareApi } from '@exposemcp/hub/integrations/cloudflare/cloudflare-api.ts';
import { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { API_TOKEN, startFakeCloudflare, TUNNEL_TOKEN } from '@exposemcp/hub/testing/fake-cloudflare.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import { online, startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import type { LogEntry } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import { ExternalResourceRepository } from './external-resource-repository.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;

interface PublicAddressFixture extends TestHub {
  relay: Awaited<ReturnType<TestHub['connectRelay']>>;
  cloudflare: Awaited<ReturnType<typeof startFakeCloudflare>>['state'];
  connect: (apiToken?: string) => Promise<TestResponse>;
  statuses: () => Promise<string[][]>;
  setMcp: (name: string, change: object) => Promise<TestResponse>;
  records: () => string[];
  uris: () => string[];
}

const PATH = '/api/v1/public-addresses';
const ZONE = { id: 'zone_1', name: 'example.com', account: { id: 'account_1' } };
const FOREIGN = { id: 'foreign', name: 'mcp-db.example.com', type: 'A', content: '192.0.2.1' };

async function setup(t: TestContext): Promise<PublicAddressFixture> {
  const cloudflare = await startFakeCloudflare(t);
  cloudflare.state.zones.push(ZONE);
  const hub = await startTestHub(t, { cloudflareUrl: cloudflare.baseUrl });
  const relay = await hub.connectRelay('home', [online('files', ['read']), online('db', ['query'])]);
  // The test Hub and its Relay use 127.0.0.1. From here on, the public address has a real domain, as in production.
  const find = HubSettingsStore.prototype.find;
  t.mock.method(HubSettingsStore.prototype, 'find', async function (this: HubSettingsStore) {
    const settings = await find.call(this);
    return settings && { ...settings, publicUrl: 'https://hub.example.com' };
  });
  const connect = (apiToken: string = API_TOKEN): Promise<TestResponse> =>
    hub.owner('PUT', '/api/v1/integrations/cloudflare', { body: { apiToken } });
  const statuses = async (): Promise<string[][]> => {
    const { items } = (await hub.owner('GET', PATH)).body as { items: { name: string; status: string }[] };
    return items.filter(({ status }) => status !== 'ok').map(({ name, status }) => [name, status]);
  };
  const setMcp = async (name: string, change: object): Promise<TestResponse> => {
    const { items } = (await hub.owner('GET', '/api/v1/mcps')).body;
    const { id } = items.find((mcp: { name: string }) => mcp.name === name);
    return hub.owner('PATCH', `/api/v1/mcps/${id}`, { body: change });
  };
  const records = (): string[] => cloudflare.state.records.map(({ name }) => name).sort();
  const uris = (): string[] => hub.workos.state.oauthResources.map(({ uri }) => uri);
  return { ...hub, relay, cloudflare: cloudflare.state, connect, statuses, setMcp, records, uris };
}

/** Seeds a resource created by a previous Hub, not an owner-managed address. */
async function legacyResource({ paths, workos }: TestHub, id: string): Promise<void> {
  const name = `https://mcp-${id}.example.com/mcp`;
  workos.state.oauthResources.push({
    id,
    uri: name,
    object: 'authkit_oauth_resource',
    default: false,
    created_at: '',
    updated_at: '',
  });

  const db = openDatabase(paths.database);
  try {
    await new ExternalResourceRepository(db).save({ type: 'oauth_resource', name, externalId: id });
  } finally {
    await db.destroy();
  }
}

test('one command makes an MCP public, and one removes it again', async (t) => {
  const { cloudflare, connect, setMcp, records, uris, statuses, workos, paths } = await setup(t);
  assert.equal((await connect()).status, 200);
  assert.deepEqual(records(), ['hub.example.com']);
  assert.deepEqual(
    workos.state.redirectUris.map(({ uri }) => uri),
    ['https://hub.example.com/auth/callback'],
  );
  assert.equal(await readFile(paths.tunnelToken, 'utf8'), TUNNEL_TOKEN);
  assert.equal((await stat(paths.tunnelToken)).mode & 0o777, 0o600);

  assert.equal((await setMcp('files', { exposed: true })).status, 200);
  assert.deepEqual(records(), ['hub.example.com', 'mcp-files.example.com']);
  assert.deepEqual(uris(), []);
  assert.equal(
    workos.state.requests.some(({ path }) => path.includes('authkit_oauth_resources')),
    false,
  );
  assert.deepEqual(await statuses(), []);

  assert.equal((await setMcp('files', { hostname: 'mcp-docs.example.com' })).status, 200);
  assert.deepEqual([records(), uris()], [['hub.example.com', 'mcp-docs.example.com'], []]);

  assert.equal((await setMcp('files', { exposed: false })).status, 200);
  assert.deepEqual([records(), uris()], [['hub.example.com'], []]);
  assert.equal(cloudflare.tunnels.length, 1);
});

test('a failure in the middle can be retried without duplicates', async (t) => {
  const fixture = await setup(t);
  const { cloudflare, connect, setMcp, owner, records, uris, statuses, workos, events } = fixture;

  cloudflare.failNext = {
    method: 'PUT',
    path: '/client/v4/accounts/account_1/cfd_tunnel/tunnel_1/configurations',
    status: 403,
  };

  const failed = await connect();

  assert.deepEqual([failed.status, failed.body.code], [502, 'public_address_incomplete']);
  assert.match(failed.body.detail, /tunnel exposemcp-.*Injected Cloudflare failure/);
  assert.deepEqual(records(), [], 'no DNS record without a tunnel');

  assert.equal((await connect()).status, 200);
  assert.equal(cloudflare.tunnels.length, 1);

  await legacyResource(fixture, 'files');
  workos.state.failNext = { path: 'DELETE /user_management/authkit_oauth_resources/files', status: 403 };

  assert.match((await setMcp('files', { exposed: true })).body.detail, /oauth_resource https:.*Forced failure/);
  assert.deepEqual([records().length, uris()], [2, ['https://mcp-files.example.com/mcp']]);

  assert.equal((await owner('POST', `${PATH}/repairs`)).status, 200);
  assert.deepEqual([records(), uris()], [['hub.example.com', 'mcp-files.example.com'], []]);
  assert.deepEqual(await statuses(), []);

  assert.ok(events.some(({ event, error }) => event === 'external_resource_failed' && error.message));
  assert.ok(!JSON.stringify(events).includes(API_TOKEN) && !JSON.stringify(events).includes(TUNNEL_TOKEN));
});

test('never touches a tunnel or DNS record of the owner', async (t) => {
  const { cloudflare, connect, setMcp, owner, statuses } = await setup(t);
  const tunnel = { id: 'own_tunnel', name: 'Macbook', deleted_at: null };
  const ingress = [{ hostname: 'other.example.com', service: 'http://localhost:1' }];
  cloudflare.tunnels.push(tunnel);
  cloudflare.configurations.set(tunnel.id, { ingress });
  cloudflare.records.push(FOREIGN, { ...FOREIGN, id: 'other', name: 'other.example.com' });
  await connect();

  const refused = await setMcp('db', { exposed: true });
  assert.match(refused.body.detail, /dns_record mcp-db\.example\.com: conflict/);
  assert.deepEqual(await statuses(), [['mcp-db.example.com', 'conflict']]);
  // A problem with one MCP does not disturb another one.
  assert.equal((await setMcp('files', { exposed: true })).status, 200);
  await owner('POST', `${PATH}/repairs`);
  await setMcp('db', { exposed: false });
  await setMcp('files', { exposed: false });

  const changes = cloudflare.requests.filter(({ method }) => method !== 'GET').map(({ path }) => path);
  assert.ok(!changes.some((path) => /own_tunnel|foreign|other/.test(path)));
  assert.deepEqual([cloudflare.tunnels[0], cloudflare.configurations.get(tunnel.id)], [tunnel, { ingress }]);
  assert.deepEqual(
    cloudflare.records.map(({ id }) => id).filter((id) => !id.startsWith('dns_')),
    ['foreign', 'other'],
  );
});

test('shows changes from outside, and repairs them on request', async (t) => {
  const { cloudflare, connect, setMcp, owner, records, statuses } = await setup(t);
  await connect();
  await setMcp('files', { exposed: true });
  cloudflare.records.splice(1, 1);
  cloudflare.configurations.set('tunnel_1', { ingress: [{ service: 'http://elsewhere' }] });
  const before = cloudflare.requests.length;
  const shown = await statuses();
  assert.deepEqual(
    shown.map(([, status]) => status),
    ['changed', 'missing'],
  );
  assert.ok(
    cloudflare.requests.slice(before).every(({ method }) => method === 'GET'),
    'showing changes nothing',
  );
  await owner('POST', `${PATH}/repairs`);
  assert.deepEqual(await statuses(), []);
  assert.deepEqual(records(), ['hub.example.com', 'mcp-files.example.com']);
  assert.equal(cloudflare.tunnels.length, 1);

  // Without the Cloudflare settings, the Hub says what it cannot delete, and finishes it later.
  await owner('DELETE', '/api/v1/integrations/cloudflare');
  assert.match((await setMcp('files', { exposed: false })).body.detail, /Cloudflare integration is not set up/);
  await connect();
  assert.deepEqual(records(), ['hub.example.com']);
});

test('leaves owner addresses alone, refuses a wrong token, and cleans up after a Relay', async (t) => {
  const { cloudflare, connect, setMcp, owner, records, uris, relay, workos } = await setup(t);

  const wrong = await connect('wrong');
  assert.deepEqual([wrong.status, wrong.body.code], [422, 'integration_test_failed']);
  for (const [path, permission] of [
    ['accounts/account_1/cfd_tunnel', /"Account, Cloudflare One Connector: cloudflared, Edit"/],
    ['zones/zone_1/dns_records', /"Zone, DNS, Edit"/],
  ] as const) {
    cloudflare.failNext = { method: 'GET', path: `/client/v4/${path}`, status: 403 };
    assert.match((await connect()).body.detail, permission);
  }

  await connect();

  const wildcard = { object: 'authkit_oauth_resource', default: false, created_at: '', updated_at: '' };
  workos.state.oauthResources.push({ ...wildcard, id: 'wildcard', uri: 'https://mcp-*.example.com/mcp' });
  workos.state.oauthResources.push({ ...wildcard, id: 'manual', uri: 'https://mcp-db.example.com/mcp' });

  await Promise.all([setMcp('files', { exposed: true }), setMcp('db', { exposed: true })]);
  assert.deepEqual(records(), ['hub.example.com', 'mcp-db.example.com', 'mcp-files.example.com']);

  assert.equal((await owner('DELETE', `/api/v1/relays/${relay.id}`)).status, 204);
  assert.deepEqual(records(), ['hub.example.com']);
  assert.deepEqual(uris(), ['https://mcp-*.example.com/mcp', 'https://mcp-db.example.com/mcp']);
  assert.equal(
    workos.state.requests.some(({ path }) => path.includes('authkit_oauth_resources')),
    false,
  );
});

test('one reconciliation uses the most specific zone for each full hostname', async (t) => {
  const { cloudflare, connect, setMcp, owner } = await setup(t);
  const delegated = 'files.example.com';
  cloudflare.zones.push({ ...ZONE, id: 'zone_delegated', name: delegated });
  assert.equal((await setMcp('files', { hostname: delegated, exposed: true })).status, 200);
  assert.equal((await connect()).status, 200);
  const dnsPosts = cloudflare.requests.filter(({ method, path }) => method === 'POST' && path.endsWith('/dns_records'));
  assert.deepEqual(
    dnsPosts.map(({ path }) => path),
    ['/client/v4/zones/zone_1/dns_records', '/client/v4/zones/zone_delegated/dns_records'],
  );
  const lookup = t.mock.method(CloudflareApi.prototype, 'findZone');
  assert.equal((await owner('GET', PATH)).status, 200);
  assert.deepEqual(
    lookup.mock.calls.map(({ arguments: [hostname] }) => hostname),
    ['hub.example.com', delegated],
  );
});

test('GET does not allocate a tunnel name; repair persists it before creation and retries it', async (t) => {
  const { cloudflare, connect, owner, paths } = await setup(t);
  cloudflare.failNext = { method: 'POST', path: '/client/v4/accounts/account_1/cfd_tunnel', status: 403 };
  assert.equal((await connect()).status, 502);
  const db = new Sqlite(paths.database);
  t.after(() => db.close());
  const name = db.prepare<[], { value: string }>("SELECT value FROM settings WHERE name = 'tunnel_name'");
  assert.ok(name.get(), 'the mutation saves intent before talking to Cloudflare');
  db.prepare("DELETE FROM settings WHERE name = 'tunnel_name'").run();
  const before = cloudflare.requests.length;
  assert.equal((await owner('GET', PATH)).status, 200);
  assert.equal(name.get(), undefined);
  assert.ok(cloudflare.requests.slice(before).every(({ method }) => method === 'GET'));
  cloudflare.failNext = { method: 'POST', path: '/client/v4/accounts/account_1/cfd_tunnel', status: 403 };
  await owner('POST', '/api/v1/public-addresses/repairs');
  const intended = JSON.parse(name.get()!.value).name;
  assert.equal(cloudflare.tunnels.length, 0);
  assert.equal((await owner('POST', '/api/v1/public-addresses/repairs')).status, 200);
  assert.deepEqual(
    cloudflare.tunnels.map((tunnel) => tunnel.name),
    [intended],
  );
  assert.equal(JSON.parse(name.get()!.value).name, intended);
});

test('owner audit records every committed change once even when public addresses fail afterwards', async (t) => {
  const fixture = await setup(t);
  const { cloudflare, connect, setMcp, owner, paths, relay, workos } = fixture;

  const changes = async (): Promise<LogEntry[]> =>
    (await readTestAudit(paths.logs)).filter(({ event }) => event === 'owner_change');
  const before = (await changes()).length;

  assert.equal((await connect('rejected-fixture')).status, 422);
  assert.equal((await changes()).length, before);

  cloudflare.failNext = { method: 'POST', path: '/client/v4/accounts/account_1/cfd_tunnel', status: 403 };
  const saved = await connect();
  assert.deepEqual([saved.status, saved.body.code], [502, 'public_address_incomplete']);
  assert.equal((await owner('GET', '/api/v1/integrations/cloudflare')).body.configured, true);

  assert.equal((await connect()).status, 200);

  await legacyResource(fixture, 'previous');
  workos.state.failNext = { path: 'DELETE /user_management/authkit_oauth_resources/previous', status: 403 };

  const exposed = await setMcp('files', { exposed: true });
  assert.deepEqual([exposed.status, exposed.body.code], [502, 'public_address_incomplete']);

  const { items } = (await owner('GET', '/api/v1/mcps')).body;
  const files = items.find(({ name }: { name: string }) => name === 'files');
  assert.equal(files.exposed, true);

  assert.equal((await owner('POST', '/api/v1/public-addresses/repairs')).status, 200);
  assert.equal((await setMcp('db', { exposed: true })).status, 200);
  relay.report([online('db', ['query'])]);
  await waitFor(
    async (): Promise<boolean> => (await owner('GET', `/api/v1/mcps/${files.id}`)).body.status === 'offline',
  );

  await legacyResource(fixture, 'files');
  workos.state.failNext = { path: 'DELETE /user_management/authkit_oauth_resources/files', status: 403 };

  const removed = await owner('DELETE', `/api/v1/mcps/${files.id}`);
  assert.deepEqual([removed.status, removed.body.code], [502, 'public_address_incomplete']);
  assert.equal((await owner('GET', `/api/v1/mcps/${files.id}`)).status, 404);

  await legacyResource(fixture, 'db');
  workos.state.failNext = { path: 'DELETE /user_management/authkit_oauth_resources/db', status: 403 };

  const unpaired = await owner('DELETE', `/api/v1/relays/${relay.id}`);
  assert.deepEqual([unpaired.status, unpaired.body.code], [502, 'public_address_incomplete']);
  assert.equal((await owner('GET', `/api/v1/relays/${relay.id}`)).status, 404);

  const audits = (await changes()).slice(before);
  assert.deepEqual(
    audits.filter(({ resourceId }) => resourceId === 'cloudflare').map(({ details }) => details),
    [
      { method: 'PUT', route: '/api/v1/integrations/cloudflare' },
      { method: 'PUT', route: '/api/v1/integrations/cloudflare' },
    ],
  );
  assert.deepEqual(
    audits.filter(({ resourceId }) => resourceId === files.id).map(({ details }) => details),
    [
      { method: 'PATCH', route: '/api/v1/mcps/:mcpId' },
      { method: 'DELETE', route: '/api/v1/mcps/:mcpId' },
    ],
  );
  assert.equal(audits.filter(({ resourceId }) => resourceId === relay.id).length, 1);
  assert.ok(!JSON.stringify(audits).includes(API_TOKEN) && !JSON.stringify(audits).includes(TUNNEL_TOKEN));
});

const GROUPS_PATH = '/api/v1/mcp-tool-groups';
const LINK_HOSTNAME = 'mcp-team.example.com';
const enableLink = { link: { enabled: true } };
const disableLink = { link: { enabled: false } };

/** Creates the group "team" with the MCP "files" and returns the path of the group. */
async function createTeamGroup({ owner }: PublicAddressFixture): Promise<string> {
  const { items } = (await owner('GET', '/api/v1/mcps')).body;
  const files = items.find((mcp: { name: string }) => mcp.name === 'files');
  const created = await owner('POST', GROUPS_PATH, { body: { name: 'team', access: [{ mcpId: files.id }] } });
  assert.equal(created.status, 201);

  return `${GROUPS_PATH}/${created.body.id}`;
}

/** Returns the status that the address list shows for one name, or undefined when the name is not listed. */
async function addressStatus({ owner }: PublicAddressFixture, name: string): Promise<string | undefined> {
  const { items } = (await owner('GET', PATH)).body as { items: { name: string; status: string }[] };

  return items.find((item) => item.name === name)?.status;
}

test('enabling a group link creates its DNS record and the address list shows it as ok', async (t) => {
  const fixture = await setup(t);
  await fixture.connect();
  const path = await createTeamGroup(fixture);

  const enabled = await fixture.owner('PATCH', path, { body: enableLink });

  assert.equal(enabled.status, 200);
  assert.deepEqual(fixture.records(), ['hub.example.com', LINK_HOSTNAME]);
  assert.equal(await addressStatus(fixture, LINK_HOSTNAME), 'ok');
});

test('disabling a group link removes its DNS record and keeps the saved address', async (t) => {
  const fixture = await setup(t);
  await fixture.connect();
  const path = await createTeamGroup(fixture);
  await fixture.owner('PATCH', path, { body: enableLink });

  const disabled = await fixture.owner('PATCH', path, { body: disableLink });

  assert.equal(disabled.status, 200);
  assert.deepEqual(fixture.records(), ['hub.example.com']);
  assert.equal(await addressStatus(fixture, LINK_HOSTNAME), undefined);
  assert.equal((await fixture.owner('GET', path)).body.link.hostname, LINK_HOSTNAME);
});

test('deleting a group with an enabled link removes its DNS record', async (t) => {
  const fixture = await setup(t);
  await fixture.connect();
  const path = await createTeamGroup(fixture);
  await fixture.owner('PATCH', path, { body: enableLink });

  const removed = await fixture.owner('DELETE', path);

  assert.equal(removed.status, 204);
  assert.deepEqual(fixture.records(), ['hub.example.com']);
  assert.equal(await addressStatus(fixture, LINK_HOSTNAME), undefined);
});

test('a change of label, prefix or access makes no request to Cloudflare or WorkOS', async (t) => {
  const fixture = await setup(t);
  await fixture.connect();
  const path = await createTeamGroup(fixture);
  await fixture.owner('PATCH', path, { body: enableLink });
  const { items } = (await fixture.owner('GET', '/api/v1/mcps')).body;
  const mcpIds = items.map(({ id }: { id: string }) => id);
  const cloudflareBefore = fixture.cloudflare.requests.length;
  const workosBefore = fixture.workos.state.requests.length;

  const changed = await fixture.owner('PATCH', path, {
    body: {
      label: 'Team tools',
      prefixes: [{ mcpId: mcpIds[0], prefix: 'first' }],
      access: mcpIds.map((mcpId: string) => ({ mcpId })),
    },
  });

  assert.equal(changed.status, 200);
  assert.equal(fixture.cloudflare.requests.length, cloudflareBefore);
  assert.equal(fixture.workos.state.requests.length, workosBefore);
});

test('a failing Cloudflare request keeps the link, is audited, and the same request creates the record', async (t) => {
  const fixture = await setup(t);
  const { cloudflare, owner, paths } = fixture;
  await fixture.connect();
  const path = await createTeamGroup(fixture);
  cloudflare.failNext = { method: 'POST', path: '/client/v4/zones/zone_1/dns_records', status: 403 };

  const failed = await owner('PATCH', path, { body: enableLink });

  assert.deepEqual([failed.status, failed.body.code], [502, 'public_address_incomplete']);
  assert.match(failed.body.detail, /dns_record mcp-team\.example\.com/);
  assert.equal((await owner('GET', path)).body.link.enabled, true);
  assert.deepEqual(fixture.records(), ['hub.example.com']);

  const audited = (await readTestAudit(paths.logs)).filter(
    ({ event, resourceId }) => event === 'owner_change' && resourceId === path.split('/').at(-1),
  );
  assert.deepEqual(
    audited.map(({ details }) => details),
    [
      { method: 'POST', route: '/api/v1/mcp-tool-groups' },
      { method: 'PATCH', route: '/api/v1/mcp-tool-groups/:mcpToolGroupId' },
    ],
  );

  const again = await owner('PATCH', path, { body: enableLink });

  assert.equal(again.status, 200);
  assert.deepEqual(fixture.records(), ['hub.example.com', LINK_HOSTNAME]);
});
