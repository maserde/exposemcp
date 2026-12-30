import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { startCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { online, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import type { Command } from 'commander';
import { resolveCliAccessInput } from './access-options.ts';
import { createHubProgram } from './hub-program.ts';
import { OwnerApi } from './owner-api.ts';

interface ListOptionCase {
  option: string;
  command: string[];
  args: string[];
  attribute: string;
  expected: string[];
}

const COMMA_SEPARATED_CASES: ListOptionCase[] = [
  {
    option: '--mcp',
    command: ['mcp-tool-groups', 'allow'],
    args: ['team', '--mcp', 'grafana,datagrip'],
    attribute: 'mcp',
    expected: ['grafana', 'datagrip'],
  },
  {
    option: '--mcp-tool-group',
    command: ['users', 'allow'],
    args: ['reader@example.com', '--mcp-tool-group', 'readers,editors'],
    attribute: 'mcpToolGroup',
    expected: ['readers', 'editors'],
  },
  {
    option: '--tool',
    command: ['mcp-tool-groups', 'allow'],
    args: ['team', '--mcp', 'files', '--tool', 'read,write'],
    attribute: 'tool',
    expected: ['read', 'write'],
  },
  {
    option: '--action',
    command: ['roles', 'create'],
    args: ['reviewer', '--action', 'activity.read,clients.read'],
    attribute: 'action',
    expected: ['activity.read', 'clients.read'],
  },
  {
    option: '--secret',
    command: ['mcps', 'edit'],
    args: ['files', '--secret', 'FIRST_TOKEN,SECOND_TOKEN'],
    attribute: 'secret',
    expected: ['FIRST_TOKEN', 'SECOND_TOKEN'],
  },
  {
    option: '--remove-env',
    command: ['mcps', 'edit'],
    args: ['files', '--remove-env', 'FIRST_NAME,SECOND_NAME'],
    attribute: 'removeEnv',
    expected: ['FIRST_NAME', 'SECOND_NAME'],
  },
  {
    option: '--remove-header',
    command: ['mcps', 'edit'],
    args: ['files', '--remove-header', 'X-First,X-Second'],
    attribute: 'removeHeader',
    expected: ['X-First', 'X-Second'],
  },
  {
    option: '--prefix',
    command: ['mcp-tool-groups', 'link', 'enable'],
    args: ['team', '--prefix', 'grafana=gf,datagrip=db'],
    attribute: 'prefix',
    expected: ['grafana=gf', 'datagrip=db'],
  },
];

/** Finds a command by its path, such as `mcp-tool-groups allow`, in a program. */
function findCommand(program: Command, path: string[]): Command {
  let current = program;

  for (const name of path) {
    const child = current.commands.find((candidate) => candidate.name() === name);
    assert.ok(child, `There is no command ${name}.`);

    current = child;
  }

  return current;
}

/** Parses the arguments of one command and returns the options that Commander read, without running the command. */
async function parseOptions(command: string[], args: string[]): Promise<Record<string, unknown>> {
  const program = createHubProgram();
  const target = findCommand(program, command);
  let options: Record<string, unknown> = {};

  target.action(() => {
    options = target.opts();
  });

  await program.parseAsync([...command, ...args], { from: 'user' });

  return options;
}

for (const { option, command, args, attribute, expected } of COMMA_SEPARATED_CASES) {
  test(`${option} accepts two values separated by a comma`, async () => {
    const options = await parseOptions(command, args);

    assert.deepEqual(options[attribute], expected);
  });
}

test('repeating an option and using commas can be mixed, in input order', async () => {
  const commaFirst = await parseOptions(['mcp-tool-groups', 'allow'], ['team', '--mcp', 'a,b', '--mcp', 'c']);
  const commaLast = await parseOptions(['mcp-tool-groups', 'allow'], ['team', '--mcp', 'a', '--mcp', 'b,c']);

  assert.deepEqual(commaFirst.mcp, ['a', 'b', 'c']);
  assert.deepEqual(commaLast.mcp, ['a', 'b', 'c']);
});

test('spaces around a part of a comma-separated value are removed', async () => {
  const options = await parseOptions(['mcp-tool-groups', 'allow'], ['team', '--mcp', ' grafana , datagrip ,time']);

  assert.deepEqual(options.mcp, ['grafana', 'datagrip', 'time']);
});

for (const value of ['a,,b', 'a,', ',a', '', 'a, ,b']) {
  test(`the empty part in "${value}" is refused and the error names the option`, async () => {
    await assert.rejects(parseOptions(['mcp-tool-groups', 'allow'], ['team', '--mcp', value]), {
      message: "A value for '--mcp' must not be empty. Check the commas.",
    });
  });
}

test('the error for an empty part names the option that was used', async () => {
  await assert.rejects(parseOptions(['mcp-tool-groups', 'allow'], ['team', '--mcp', 'files', '--tool', 'read,']), {
    message: "A value for '--tool' must not be empty. Check the commas.",
  });
});

test('a part that starts with a dash is refused', async () => {
  await assert.rejects(parseOptions(['mcp-tool-groups', 'allow'], ['team', '--mcp', 'grafana,-datagrip']), {
    message: "A value for '--mcp' must not start with a dash.",
  });
});

// "access group" is the old name of "MCP tool group" (BE-90).
test('the old name --access-group accepts commas and joins the list of --mcp-tool-group', async () => {
  const options = await parseOptions(
    ['users', 'allow'],
    ['reader@example.com', '--access-group', 'first,second', '--mcp-tool-group=third', '--access-group=fourth'],
  );

  assert.deepEqual(options.mcpToolGroup, ['first', 'second', 'third', 'fourth']);
});

// "access group" is the old name of "MCP tool group" (BE-90).
test('the old name --access-group refuses an empty part and names itself', async () => {
  await assert.rejects(parseOptions(['users', 'allow'], ['reader@example.com', '--access-group', 'first,,second']), {
    message: "A value for '--access-group' must not be empty. Check the commas.",
  });
});

test('--arg, --env and --header keep a comma inside one value', async () => {
  const options = await parseOptions(
    ['mcps', 'add'],
    ['files', '--relay', 'home', '--arg', 'first,second', '--arg=-y', '--env', 'LIST=a,b', '--header', 'X-List: a,b'],
  );

  assert.deepEqual(options.arg, ['first,second', '-y']);
  assert.deepEqual(options.env, ['LIST=a,b']);
  assert.deepEqual(options.header, ['X-List: a,b']);
});

test('--tool with --mcp a,b is refused, as with two --mcp', async () => {
  const options = await parseOptions(
    ['keys', 'create'],
    ['script', '--days', '2', '--mcp', 'files,reports', '--tool', 'read'],
  );
  const input = {
    args: [],
    options: { mcp: options.mcp as string[], tool: options.tool as string[] },
    api: new OwnerApi('unused'),
    paths: hubPaths('unused'),
  };

  await assert.rejects(resolveCliAccessInput(input), { message: '--tool works only with one --mcp.' });
});

test('--tool selects a tool with a comma in its name by its ID, and a name with a comma is split', async (t) => {
  const { cli, connectRelay } = await startCliHub(t);
  const relay = await connectRelay('home', [online('files', ['read', 'write'])]);

  // A tool that appears later is waiting for review, so reviewing it changes something.
  relay.report([online('files', ['read', 'write', 'erase,all'])]);
  await waitFor(async () => (await cli('tools pending')).stdout.startsWith('files\terase,all\tnew'));

  const tools: { id: string; name: string }[] = JSON.parse((await cli('tools list files --json')).stdout);
  const commaTool = tools.find(({ name }) => name === 'erase,all');
  assert.ok(commaTool);

  const split = await cli('tools review files --tool erase,all');
  assert.equal(split.code, 1);
  assert.match(split.stderr, /There is no tool named "erase"\./);

  const reviewed = await cli(`tools review files --tool ${commaTool.id} --json`);
  assert.equal(reviewed.code, 0, reviewed.stderr);
  assert.deepEqual(
    JSON.parse(reviewed.stdout).map(({ name }: { name: string }) => name),
    ['erase,all'],
  );

  assert.equal((await cli('mcp-tool-groups create team')).code, 0);
  const allowed = await cli(`mcp-tool-groups allow team --mcp files --tool ${commaTool.id} --json`);
  assert.equal(allowed.code, 0, allowed.stderr);
  assert.deepEqual(JSON.parse(allowed.stdout).access[0].toolIds, [commaTool.id]);
});
