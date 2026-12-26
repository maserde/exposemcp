import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { hubPaths } from '../paths.ts';
import type { AccessGroup } from './access-options.ts';
import { OwnerApi } from './owner-api.ts';
import { type User, userCommands } from './user-commands.ts';

test('users show preserves labels, missing references, repeated sources, and catalog order', async (t: TestContext): Promise<void> => {
  const access = [{ mcpId: 'files', includeFutureTools: true, toolIds: [] }];
  const user: User = {
    id: 'reader',
    email: 'reader@example.test',
    name: null,
    mcpIds: ['missing'],
    access: [{ mcpId: 'missing', includeFutureTools: true, toolIds: [] }],
    accessGroupIds: ['second', 'missing', 'first', 'second'],
    createdAt: '2026-12-26T12:00:00.000Z',
  };
  const first: AccessGroup = { id: 'first', name: 'Readers', access, userCount: 1, apiKeyCount: 0 };
  const second = { ...first, id: 'second', access: [] };
  const duplicate = { ...first, name: 'Later label', access: [] };
  const tools = [
    {
      id: 'read',
      name: 'read',
      mcpId: 'other',
      sources: [
        { type: 'access_group', accessGroupId: 'first' },
        { type: 'direct' },
        { type: 'access_group', accessGroupId: 'missing' },
        { type: 'access_group', accessGroupId: 'first' },
      ],
    },
  ];
  const api = new OwnerApi('unused');
  const lists = new Map<string, unknown[]>([
    ['/api/v1/users', [user]],
    ['/api/v1/access-groups', [first, second, duplicate]],
    [
      '/api/v1/mcps',
      [
        { id: 'files', name: 'Storage' },
        { id: 'other', name: 'Storage' },
        { id: 'files', name: 'Later MCP' },
      ],
    ],
    ['/api/v1/clients', []],
    ['/api/v1/users/reader/tools', tools],
  ]);
  t.mock.method(api, 'list', (path: string): Promise<unknown[]> => {
    assert.ok(lists.has(path));
    return Promise.resolve(lists.get(path)!);
  });
  const { text, data } = await userCommands['users show']!.run({
    args: [user.email],
    options: {},
    api,
    paths: hubPaths('unused'),
  });
  assert.equal(
    text,
    [
      'User: reader@example.test',
      'Name: not available',
      'Access groups: Readers, removed access group, Readers, Readers',
      'Clients:',
      'No clients.',
      'Tools (MCP, tool, source):',
      'Storage\tread\tgroup Readers, direct, group removed access group, group Readers',
      'Future tools (MCP, source):',
      'removed MCP\tdirect',
      'Storage\tgroup Readers',
    ].join('\n'),
  );
  assert.equal(
    JSON.stringify(data),
    JSON.stringify({ user, accessGroups: [first, second, duplicate], clients: [], tools }),
  );
});
