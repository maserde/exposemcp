import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionSchema, expandActions } from './actions.ts';

test('the action schema enumerates exactly the management actions', () => {
  assert.deepEqual([...actionSchema.options].sort(), [
    'activity.read',
    'api_keys.manage',
    'api_keys.read',
    'clients.manage',
    'clients.read',
    'integrations.read',
    'mcp_tool_groups.manage',
    'mcp_tool_groups.read',
    'mcps.configure',
    'mcps.manage',
    'mcps.read',
    'relays.manage',
    'relays.read',
    'roles.assign',
    'roles.manage',
    'roles.read',
    'users.manage',
    'users.read',
  ]);
  assert.equal(actionSchema.safeParse('owner_only').success, false);
  assert.equal(actionSchema.safeParse('unknown.action').success, false);
});

test('manage, configure and assign include only the corresponding read action', () => {
  assert.deepEqual(expandActions([]), []);
  assert.deepEqual(expandActions(['mcps.read']), ['mcps.read']);
  assert.deepEqual(expandActions(['mcps.manage', 'mcps.configure', 'mcps.read', 'mcps.manage']), [
    'mcps.manage',
    'mcps.configure',
    'mcps.read',
  ]);
  assert.deepEqual(expandActions(['mcps.configure']), ['mcps.configure', 'mcps.read']);
  assert.deepEqual(expandActions(['mcps.manage']), ['mcps.manage', 'mcps.read']);
  assert.deepEqual(expandActions(['relays.manage']), ['relays.manage', 'relays.read']);
  assert.deepEqual(expandActions(['clients.manage']), ['clients.manage', 'clients.read']);
  assert.deepEqual(expandActions(['api_keys.manage']), ['api_keys.manage', 'api_keys.read']);
  assert.deepEqual(expandActions(['users.manage']), ['users.manage', 'users.read']);
  assert.deepEqual(expandActions(['mcp_tool_groups.manage']), ['mcp_tool_groups.manage', 'mcp_tool_groups.read']);
  assert.deepEqual(expandActions(['roles.manage']), ['roles.manage', 'roles.read']);
  assert.deepEqual(expandActions(['roles.assign']), ['roles.assign', 'roles.read']);
});
