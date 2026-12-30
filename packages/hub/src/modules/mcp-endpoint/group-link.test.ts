import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { RelayConnections } from '@exposemcp/hub/modules/relays/relay-connections.ts';
import { startAccessHub, type TestResponse, toolNames } from '@exposemcp/hub/testing/start-access-hub.ts';
import { online, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import { CallError } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';

const host = 'mcp-team.example.com';
const groups = '/api/v1/mcp-tool-groups';

type Hub = Awaited<ReturnType<typeof startAccessHub>>;

interface Fixture {
  hub: Hub;
  east: Hub['relay'];
  logs: Hub['files'];
  calls: string[];
  filesAccess: { mcpId: string; toolIds: string[] };
  id: string;
  path: string;
  patch: (body: object) => Promise<TestResponse>;
  key: string;
  keyId: string;
}

/** Creates a group with a shared tool name, a custom prefix and a key wider than the group. */
async function setup(t: TestContext): Promise<Fixture> {
  const hub = await startAccessHub(t);
  const calls: string[] = [];
  const east = await hub.connectRelay('east', [online('logs', ['read', 'read_all'])], async (call) => {
    calls.push(`${call.mcp}/${call.tool}`);
    if (call.arguments.wait) {
      call.onProgress({ progress: 3 });
      await new Promise<void>((resolve) => call.signal.addEventListener('abort', () => resolve(), { once: true }));
      calls.push('cancelled');

      throw new CallError('cancelled', 'Stopped');
    }

    return { content: [{ type: 'text', text: 'private-result' }] };
  });
  const logs = await hub.expose('logs');
  const read = await hub.toolId(hub.files.id, 'read');
  const filesAccess = { mcpId: hub.files.id, toolIds: [read] };
  const access = [filesAccess, { mcpId: logs.id }];
  const created = await hub.owner('POST', groups, { body: { name: 'team', access } });
  assert.equal(created.status, 201);

  // Keep the loopback issuer for the real OAuth fixture while seeding the reserved G1 address.
  const database = openDatabase(hub.paths.database);
  t.after(() => database.destroy());
  const id = created.body.id as string;
  await database
    .updateTable('mcp_tool_groups')
    .set({ link_hostname: host, link_enabled: 1 })
    .where('id', '=', id)
    .execute();
  const path = `${groups}/${id}`;
  const patch = (body: object): Promise<TestResponse> => hub.owner('PATCH', path, { body });
  const updated = await patch({ label: 'Team tools', prefixes: [{ mcpId: logs.id, prefix: 'east' }] });
  assert.equal(updated.status, 200);

  const key = await hub.createKey([{ mcpId: hub.files.id }, { mcpId: logs.id }, { mcpId: hub.db.id }]);
  assert.equal(key.status, 201);

  return {
    hub,
    east,
    logs,
    calls,
    filesAccess,
    id,
    path,
    patch,
    key: key.body.key as string,
    keyId: key.body.id as string,
  };
}

/** Lists tools through the public HTTP route and requires a successful response. */
async function list(fixture: Fixture, key: string = fixture.key): Promise<string[]> {
  const response = await fixture.hub.mcp(host, key, 'tools/list');
  assert.equal(response.status, 200);

  return toolNames(response);
}

/** Uses the same private input marker for allowed and denied calls. */
function call(fixture: Fixture, name: string, key: string = fixture.key): Promise<TestResponse> {
  return fixture.hub.mcp(host, key, 'tools/call', { name, arguments: { value: 'private-input' } });
}

/** Requires the exact public error without exposing the resolved member or its status. */
async function denied(fixture: Fixture, name: string, key: string = fixture.key): Promise<void> {
  const response = await call(fixture, name, key);
  const requestId = response.headers['x-request-id'];

  assert.equal(response.status, 200);
  assert.equal(response.body.error.code, -32602);
  assert.equal(
    response.body.error.message,
    `The MCP "team" has no tool named "${name}". (tool_not_found, requestId ${requestId})`,
  );
}

test('two Relays receive real names and the next request uses the new prefix', async (t) => {
  const fixture = await setup(t);
  const { logs, calls, patch } = fixture;

  assert.deepEqual(await list(fixture), ['east_read', 'east_read_all', 'files_read']);
  assert.equal((await call(fixture, 'files_read')).body.result.content[0].text, 'ran read');
  assert.equal((await call(fixture, 'east_read_all')).body.result.content[0].text, 'private-result');
  assert.equal((await patch({ prefixes: [{ mcpId: logs.id, prefix: 'new' }] })).status, 200);

  await denied(fixture, 'east_read_all');
  assert.deepEqual(await list(fixture), ['files_read', 'new_read', 'new_read_all']);
  assert.equal((await call(fixture, 'new_read')).body.result.content[0].text, 'private-result');
  assert.deepEqual(calls, ['logs/read_all', 'logs/read']);
});

test('unknown, malformed, outside, ungranted and hidden tools never reach either Relay', async (t) => {
  const fixture = await setup(t);
  const { hub, filesAccess, logs } = fixture;
  const limited = (await hub.createKey([filesAccess])).body.key;
  const dispatch = t.mock.method(RelayConnections.prototype, 'callTool');

  assert.deepEqual(await list(fixture, limited), ['files_read']);
  for (const name of ['east_unknown', 'unknown_read', 'read', 'files_write', 'db_query']) {
    await denied(fixture, name);
  }

  await denied(fixture, 'east_read', limited);
  assert.equal((await hub.owner('PATCH', `/api/v1/mcps/${logs.id}`, { body: { exposed: false } })).status, 200);
  await denied(fixture, 'east_read');

  assert.equal(dispatch.mock.callCount(), 0);
});

test('no intersection returns 403 and live key changes, revocation and expiry apply immediately', async (t) => {
  const fixture = await setup(t);
  const { hub, key, keyId } = fixture;
  const path = `/api/v1/api-keys/${keyId}`;
  const access = [{ mcpId: hub.db.id }];
  assert.equal((await hub.owner('PATCH', path, { body: { access } })).status, 200);

  const refused = await hub.mcp(host, key, 'tools/list');
  assert.deepEqual([refused.status, refused.body.code], [403, 'access_denied']);
  assert.equal((await hub.owner('PATCH', path, { body: { mcpToolGroupIds: [fixture.id] } })).status, 200);
  assert.deepEqual(await list(fixture), ['east_read', 'east_read_all', 'files_read']);

  assert.equal((await hub.owner('PATCH', path, { body: { status: 'revoked' } })).status, 200);
  assert.equal((await hub.mcp(host, key, 'tools/list')).status, 401);

  const expiring = (await hub.createKey([fixture.filesAccess])).body.key;
  assert.deepEqual(await list(fixture, expiring), ['files_read']);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3_601_000 });

  assert.equal((await hub.mcp(host, expiring, 'tools/list')).status, 401);
});

for (const state of ['hidden', 'offline', 'missing', 'disconnected']) {
  test(`member state ${state} leaves the other Relay usable`, async (t) => {
    const fixture = await setup(t);
    const { hub, east, logs } = fixture;
    const onlyLogs = (await hub.createKey([{ mcpId: logs.id }])).body.key;
    const limited = (await hub.createKey([fixture.filesAccess])).body.key;

    if (state === 'hidden') {
      assert.equal((await hub.owner('PATCH', `/api/v1/mcps/${logs.id}`, { body: { exposed: false } })).status, 200);
    } else if (state === 'disconnected') {
      east.relay.close();
    } else {
      east.report(state === 'missing' ? [] : [{ ...online('logs', []), status: 'offline' }]);
    }

    await waitFor(async () => (await list(fixture)).length === 1);
    assert.deepEqual(await list(fixture), ['files_read']);
    assert.deepEqual(await list(fixture, onlyLogs), []);
    assert.equal((await call(fixture, 'files_read')).body.result.content[0].text, 'ran read');
    await denied(fixture, 'east_read', limited);

    if (state === 'hidden') {
      await denied(fixture, 'east_read');
    } else {
      const errors: Record<string, string> = {
        offline: 'mcp_unavailable',
        disconnected: 'relay_offline',
        missing: 'mcp_not_found',
      };
      assert.match(
        (await call(fixture, 'east_read')).body.error.message,
        new RegExp(`\\(${errors[state]}, requestId `),
      );
    }
  });
}

test('removing a tool, a member and the group affects the next request', async (t) => {
  const fixture = await setup(t);
  const { hub, filesAccess, logs, patch, path, key } = fixture;
  const read = await hub.toolId(logs.id, 'read');
  const access = [filesAccess, { mcpId: logs.id, toolIds: [read] }];

  assert.equal((await patch({ access })).status, 200);
  assert.deepEqual(await list(fixture), ['east_read', 'files_read']);
  await denied(fixture, 'east_read_all');

  assert.equal((await patch({ access: [filesAccess] })).status, 200);
  assert.deepEqual(await list(fixture), ['files_read']);
  await denied(fixture, 'east_read');

  assert.equal((await hub.owner('DELETE', path)).status, 204);
  assert.equal((await hub.mcp(host, key, 'tools/list')).status, 404);
});

test('group discovery and initialization use the group address, name and label; member tokens fail', async (t) => {
  const { hub, key } = await setup(t);
  const token = await hub.tokens.issue(hub.files.hostname);
  const response = await hub.mcp(host, token, 'tools/list');

  assert.equal(response.status, 401);
  assert.ok(
    String(response.headers['www-authenticate']).includes(
      'resource_metadata="https://mcp-team.example.com/.well-known/oauth-protected-resource/mcp"',
    ),
  );
  for (const suffix of ['', '/mcp']) {
    const metadata = await hub.visitor('GET', `/.well-known/oauth-protected-resource${suffix}`, { headers: { host } });
    assert.equal(metadata.body.resource, 'https://mcp-team.example.com/mcp');
    const discovery = await hub.visitor('GET', `/.well-known/oauth-authorization-server${suffix}`, {
      headers: { host },
    });
    assert.equal(discovery.body.issuer, hub.url);
  }

  const initialized = await hub.mcp(host, key, 'initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'fixture', version: '1' },
  });

  assert.deepEqual(initialized.body.result.serverInfo, { name: 'team', title: 'Team tools', version: '1.0.0' });
});

test('disabling a link hides its metadata and endpoint but keeps both member addresses', async (t) => {
  const { hub, key, patch, logs } = await setup(t);
  assert.equal((await patch({ link: { enabled: false } })).status, 200);

  const unknown = await hub.mcp('unknown.example.com', key, 'tools/list');
  const disabled = await hub.mcp(host, key, 'tools/list');

  assert.deepEqual([disabled.status, disabled.body.detail], [404, unknown.body.detail]);
  assert.equal((await hub.visitor('GET', '/.well-known/oauth-protected-resource', { headers: { host } })).status, 404);
  assert.deepEqual(toolNames(await hub.mcp(hub.files.hostname, key, 'tools/list')), ['read', 'write']);
  assert.deepEqual(toolNames(await hub.mcp(logs.hostname, key, 'tools/list')), ['read', 'read_all']);
});

test('one and five members use the same number of SQL statements for list and call', async (t) => {
  const fixture = await setup(t);
  const { hub, patch, filesAccess, logs, id } = fixture;
  await hub.connectRelay('more', [online('one', ['read']), online('two', ['read'])]);
  const one = await hub.expose('one');
  const two = await hub.expose('two');
  const key = await hub.owner('POST', '/api/v1/api-keys', {
    body: { name: 'group', mcpToolGroupIds: [id], expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  });
  assert.equal(key.status, 201);
  const prepare = t.mock.method(Sqlite.prototype, 'prepare');

  /** Warms the throttled last-use write before counting both complete requests. */
  const measure = async (access: object[], expectedTools: number): Promise<number[]> => {
    assert.equal((await patch({ access })).status, 200);
    assert.equal((await list(fixture, key.body.key)).length, expectedTools);

    const start = prepare.mock.callCount();
    await list(fixture, key.body.key);
    const middle = prepare.mock.callCount();
    const response = await call(fixture, 'files_read', key.body.key);
    assert.equal(response.body.result.content[0].text, 'ran read');

    return [middle - start, prepare.mock.callCount() - middle];
  };

  const small = await measure([filesAccess], 1);
  const large = await measure([filesAccess, ...[logs, hub.db, one, two].map(({ id }) => ({ mcpId: id }))], 6);

  assert.ok(small.every((count) => count > 0));
  assert.deepEqual(large, small);
});

test('legacy progress and cancellation stay scoped to the group address and credential', {
  timeout: 10000,
}, async (t) => {
  const { hub, logs, key, calls } = await setup(t);
  const other = (await hub.createKey([{ mcpId: logs.id }])).body.key;
  const post = (hostname: string, token: string, body: object): Promise<TestResponse> =>
    hub.visitor('POST', '/mcp', {
      headers: {
        host: hostname,
        authorization: `Bearer ${token}`,
        'mcp-session-id': 'legacy-session',
        'mcp-protocol-version': '2025-03-26',
        accept: 'application/json, text/event-stream',
      },
      body: { jsonrpc: '2.0', ...body },
    });
  const cancel = { method: 'notifications/cancelled', params: { requestId: 41 } };
  const running = post(host, key, {
    id: 41,
    method: 'tools/call',
    params: { name: 'east_read', arguments: { wait: true }, _meta: { progressToken: 'watch' } },
  });
  await waitFor(() => calls.length === 1);

  assert.equal((await post(logs.hostname, key, cancel)).status, 202);
  assert.equal((await post(host, other, cancel)).status, 202);
  assert.equal(
    (await hub.mcp(host, key, 'tools/call', { name: 'east_read_all' })).body.result.content[0].text,
    'private-result',
  );
  assert.deepEqual(calls, ['logs/read', 'logs/read_all']);

  assert.equal((await post(host, key, cancel)).status, 202);
  await waitFor(() => calls.includes('cancelled'));
  const response = await running;

  assert.match(response.body, /notifications\/progress/);
  assert.match(response.body, /"progressToken":"watch"/);
  assert.match(response.body, /"progress":3/);
  assert.match(response.body, /cancelled/);
});

test('audit, activity and app logs distinguish real, denied and unresolved calls without leaking payloads', async (t) => {
  const fixture = await setup(t);
  const { hub, logs, id, key } = fixture;
  assert.equal((await hub.owner('PATCH', `/api/v1/mcps/${logs.id}`, { body: { logInputs: true } })).status, 200);

  const successful = await call(fixture, 'east_read_all');
  const blocked = await call(fixture, 'files_write');
  const unknown = await call(fixture, 'unknown_read');
  const single = await hub.mcp(hub.files.hostname, key, 'tools/call', { name: 'read' });
  const audit = (await hub.readLogs('audit')).filter(({ event }) => event === 'tool_called');
  const activity = (await hub.owner('GET', '/api/v1/activity')).body.items;

  for (const [response, mcpId, mcp, tool, result, relayId] of [
    [successful, logs.id, 'logs', 'read_all', 'success', fixture.east.id],
    [blocked, hub.files.id, 'files', 'write', 'denied', hub.relay.id],
    [unknown, id, 'team', 'unknown_read', 'denied', null],
    [single, hub.files.id, 'files', 'read', 'success', hub.relay.id],
  ] as const) {
    const requestId = response.headers['x-request-id'];
    const saved = audit.find((entry) => entry.requestId === requestId);
    const item = activity.find((entry: { requestId: string }) => entry.requestId === requestId);
    const app = hub.events.filter((entry) => entry.requestId === requestId && entry.event.startsWith('tool_call_'));
    assert.deepEqual(
      app.map(({ event }) => event),
      ['tool_call_started', result === 'success' ? 'tool_call_finished' : 'tool_call_failed'],
    );
    assert.deepEqual([saved.result, item.result, saved.relayId], [result, result, relayId]);
    if (result === 'denied') {
      assert.equal(app[1]?.outcome, 'denied');
    }

    for (const entry of [saved, item, ...app]) {
      assert.deepEqual(
        [entry.mcpId, entry.mcp, entry.tool, entry.mcpToolGroupId, entry.mcpToolGroup],
        [mcpId, mcp, tool, response === single ? null : id, response === single ? null : 'team'],
      );
    }
  }

  const inputs = await hub.readLogs('audit-inputs');
  assert.deepEqual(
    inputs.map(({ requestId }) => requestId),
    [successful.headers['x-request-id']],
  );
  assert.doesNotMatch(JSON.stringify([audit, activity, hub.events, inputs]), /private-input|private-result/);
});
