import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startAccessHub, toolNames } from '@exposemcp/hub/testing/start-access-hub.ts';
import { online, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

test('new tools stay blocked by default, and a removed tool stays blocked with future tools', async (t) => {
  const { files, createKey, toolId, mcp, relay, owner } = await startAccessHub(t);
  const normal = (await createKey([{ mcpId: files.id }])).body.key;
  const readOnly = [await toolId(files.id, 'read')];
  const future = (await createKey([{ mcpId: files.id, toolIds: readOnly, includeFutureTools: true }])).body.key;
  relay.report([online('files', ['read', 'write', 'erase'])]);
  await waitFor(async () => (await toolId(files.id, 'erase')) !== undefined);
  assert.deepEqual(toolNames(await mcp(files.hostname, normal, 'tools/list')), ['read', 'write']);
  assert.deepEqual(toolNames(await mcp(files.hostname, future, 'tools/list')), ['read', 'erase']);

  const pending = async (): Promise<any> =>
    (await owner('GET', '/api/v1/tools')).body.items
      .filter((tool: any) => tool.review !== 'reviewed')
      .map((tool: any) => [tool.name, tool.review]);
  assert.deepEqual(await pending(), [['erase', 'new']]);
  await owner('PATCH', `/api/v1/tools/${await toolId(files.id, 'erase')}`, { body: { review: 'reviewed' } });
  assert.deepEqual(await pending(), []);
  const changed = online('files', ['read', 'write', 'erase']);
  changed.tools[0]!.description = 'Now also sends the file away';
  relay.report([changed]);
  await waitFor(async () => (await pending()).length === 1);
  assert.deepEqual(await pending(), [['read', 'changed']]);
  assert.deepEqual(toolNames(await mcp(files.hostname, normal, 'tools/list')), ['read', 'write'], 'it keeps working');
});

test('a hostname belongs to one MCP, and removing a Relay removes its MCPs and access', async (t) => {
  const { files, db, owner, createKey, relay } = await startAccessHub(t);
  const taken = await owner('PATCH', `/api/v1/mcps/${db.id}`, { body: { hostname: files.hostname } });
  assert.deepEqual([taken.status, taken.body.code], [409, 'hostname_taken']);
  assert.equal((await owner('PATCH', `/api/v1/mcps/${db.id}`, { body: { hostname: 'Not a host' } })).status, 422);
  assert.equal((await owner('DELETE', `/api/v1/mcps/${db.id}`)).body.code, 'mcp_in_use');
  const { id } = (await createKey([{ mcpId: files.id }])).body;
  assert.equal((await owner('DELETE', `/api/v1/relays/${relay.id}`)).status, 204);
  assert.deepEqual((await owner('GET', '/api/v1/mcps')).body.items, []);
  assert.deepEqual((await owner('GET', `/api/v1/api-keys/${id}`)).body.access, []);
});
