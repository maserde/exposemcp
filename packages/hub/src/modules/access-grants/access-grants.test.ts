import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startAccessHub } from '@exposemcp/hub/testing/start-access-hub.ts';
import { online } from '@exposemcp/hub/testing/start-test-hub.ts';

test('access to an MCP without known tools is refused, except with future tools', async (t) => {
  const { connectRelay, createKey, expose } = await startAccessHub(t);
  await connectRelay('office', [{ ...online('ide', []), status: 'offline' }]);
  const { id: mcpId } = await expose('ide');
  const refused = await createKey([{ mcpId }]);
  assert.equal(refused.status, 422);
  assert.match(refused.body.errors[0].message, /"ide" has no known tools yet/);
  assert.equal((await createKey([{ mcpId, includeFutureTools: true }])).status, 201);
  assert.equal((await createKey([{ mcpId, toolIds: [] }])).status, 201, 'an explicit choice');
});
