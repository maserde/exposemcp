import assert from 'node:assert/strict';
import { test } from 'node:test';
import { online } from '@exposemcp/hub/testing/start-test-hub.ts';
import { checkedRelay, listTools, resolveTool, type ToolAccess } from './endpoint-tools.ts';

const member = {
  mcpId: 'm1',
  mcp: 'files',
  relayId: 'r1',
  exposed: true,
  logInputs: false,
  tools: new Set(['read_all']),
};
const access: ToolAccess = {
  mcpId: 'g1',
  mcp: 'team',
  label: null,
  hostname: 'team.example.com',
  members: new Map([['docs', member]]),
};

test('listing changes only the public name and leaves the Relay report intact', () => {
  const report = online('files', ['read_all', 'write']);
  const definition = { ...report.tools[0]!, description: 'Read all files' };
  report.tools[0] = definition;

  const result = listTools(access, { isOnline: () => true, mcps: () => [report] });

  assert.deepEqual(result, [{ ...definition, name: 'docs_read_all' }]);
  assert.equal(report.tools[0].name, 'read_all');
});

test('resolution splits once and checks denied names before reading Relay state', () => {
  const resolved = resolveTool(access, 'docs_read_all');
  assert.deepEqual(resolved, {
    mcpId: 'm1',
    mcp: 'files',
    relayId: 'r1',
    tool: 'read_all',
    allowed: true,
    logInputs: false,
  });

  for (const name of ['docs', 'docs_', '_read_all', 'docs_write', 'other_read_all']) {
    const target = resolveTool(access, name);

    assert.throws(
      () => checkedRelay(access, name, target, { isOnline: () => assert.fail(), mcps: () => assert.fail() }),
      { code: 'tool_not_found', message: `The MCP "team" has no tool named "${name}".` },
    );
  }
});
