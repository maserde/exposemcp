import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import Sqlite from 'better-sqlite3';
import type { FastifyRequest } from 'fastify';
import { McpAuthorizer } from './mcp-authorizer.ts';
import type { CallAccess } from './mcp-endpoint.ts';

test('authorization performs exactly three database reads for known API keys, with or without groups', async (t: TestContext): Promise<void> => {
  const { connectRelay, expose, owner, mcp } = await startTestHub(t);
  await connectRelay('home', [online('files', ['read']), online('other', ['query'])]);
  const files = await expose('files');
  const other = await expose('other');
  const group = await owner('POST', '/api/v1/mcp-tool-groups', {
    body: { name: 'readers', access: [{ mcpId: files.id }, { mcpId: other.id }] },
  });
  assert.equal(group.status, 201);
  const prepare = t.mock.method(Sqlite.prototype, 'prepare');
  const authorize = McpAuthorizer.prototype.authorize;
  const reads: number[] = [];
  const writes: number[] = [];
  t.mock.method(
    McpAuthorizer.prototype,
    'authorize',
    async function (this: McpAuthorizer, request: FastifyRequest): Promise<CallAccess> {
      const start = prepare.mock.callCount();
      try {
        return await authorize.call(this, request);
      } finally {
        const statements = prepare.mock.calls.slice(start);
        reads.push(statements.filter(({ result }) => result?.reader === true).length);
        writes.push(statements.filter(({ result }) => result?.reader === false).length);
      }
    },
  );

  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  const direct = await owner('POST', '/api/v1/api-keys', {
    body: { name: 'direct', expiresAt, access: [{ mcpId: files.id }, { mcpId: other.id }] },
  });
  const grouped = await owner('POST', '/api/v1/api-keys', {
    body: { name: 'grouped', expiresAt, mcpToolGroupIds: [group.body.id] },
  });
  assert.equal(direct.status, 201);
  assert.equal(grouped.status, 201);
  for (const { key } of [direct.body, grouped.body]) {
    const first = await mcp(files.hostname, key, 'tools/list');
    const second = await mcp(files.hostname, key, 'tools/list');
    assert.equal(first.status, 200);
    assert.deepEqual(
      second.body.result.tools.map(({ name }: { name: string }) => name),
      ['read'],
    );
  }
  assert.equal(
    (
      await owner('PATCH', `/api/v1/mcp-tool-groups/${group.body.id}`, {
        body: { access: [{ mcpId: other.id }] },
      })
    ).status,
    200,
  );
  assert.equal((await mcp(files.hostname, grouped.body.key, 'tools/list')).status, 403);
  assert.deepEqual(reads, [3, 3, 3, 3, 3]);
  assert.deepEqual(writes, [1, 0, 1, 0, 0]);
});
