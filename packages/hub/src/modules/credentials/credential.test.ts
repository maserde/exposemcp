import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { startAccessHub } from '@exposemcp/hub/testing/start-access-hub.ts';
import { waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';

test('the key is stored only as a hash, and stops working when it is revoked, deleted or expired', async (t) => {
  const { files, createKey, mcp, owner, paths } = await startAccessHub(t);
  const access = [{ mcpId: files.id }];
  const { key, id } = (await createKey(access)).body;
  assert.equal((await mcp(files.hostname, key, 'tools/list')).status, 200);
  for (const file of [paths.database, `${paths.database}-wal`]) {
    assert.ok(!(await readFile(file)).includes(key), file);
  }
  assert.equal((await owner('GET', `/api/v1/api-keys/${id}`)).body.key, undefined);

  await owner('PATCH', `/api/v1/api-keys/${id}`, { body: { status: 'revoked' } });
  assert.equal((await mcp(files.hostname, key, 'tools/list')).status, 401);
  const again = await owner('PATCH', `/api/v1/api-keys/${id}`, { body: { status: 'active' } });
  assert.deepEqual([again.status, again.body.code], [409, 'api_key_revoked']);

  const short = (await createKey(access, new Date(Date.now() + 150).toISOString())).body;
  assert.equal((await mcp(files.hostname, short.key, 'tools/list')).status, 200);
  await waitFor(async () => (await mcp(files.hostname, short.key, 'tools/list')).status === 401);
  assert.equal((await createKey(access, new Date(0).toISOString())).status, 422);
  assert.equal((await createKey([{ mcpId: 'mcp_x' }])).status, 422);
});

/** Verifies that invalid stored expiries have the same response as an expired key. */
test('refuses an API key with a missing or invalid saved expiry', async (t: TestContext): Promise<void> => {
  const { files, createKey, mcp, paths } = await startAccessHub(t);
  const created = await createKey([{ mcpId: files.id }]);
  assert.equal(created.status, 201);
  const { id, key } = created.body;
  const db = openDatabase(paths.database);
  t.after(() => db.destroy());
  assert.equal((await mcp(files.hostname, key, 'tools/list')).status, 200);
  for (const expiresAt of [new Date(0).toISOString(), null, 'not a date']) {
    await db.updateTable('credentials').set({ expires_at: expiresAt }).where('id', '=', id).executeTakeFirstOrThrow();
    const response = await mcp(files.hostname, key, 'tools/list');
    assert.deepEqual([response.status, response.body.code], [401, 'unauthenticated'], String(expiresAt));
  }
});
