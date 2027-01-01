import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import type { Command } from 'commander';
import { createHubProgram } from './hub-program.ts';
import { changeChecklist, setupChecklist } from './setup-commands.ts';

interface StartedHub {
  child: ChildProcessWithoutNullStreams;
  output: string;
}
interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}
interface CliFixture {
  dir: string;
  start: (port: number) => Promise<StartedHub>;
  hub: (...args: string[]) => Promise<CliResult>;
}

const file = (path: string): string => new URL(path, import.meta.url).pathname;

async function setup(t: TestContext): Promise<CliFixture> {
  // A short path, because the address of a local socket is limited to about 100 characters.
  const dir = await mkdtemp(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'hub-'));
  t.after(() => rm(dir, { recursive: true }));
  const env = { ...process.env, DATA_DIR: dir };
  const start = async (port: number): Promise<StartedHub> => {
    const child = spawn(process.execPath, [file('../main.ts')], { env: { ...env, PORT: String(port) } });
    t.after(() => child.kill('SIGKILL'));
    const output = await new Promise<string>((resolve) => {
      let text = '';
      child.stdout.on('data', (part) => {
        text += part;
        if (/hub_started|hub_start_failed/.test(text)) {
          resolve(text);
        }
      });
    });
    return { child, output };
  };
  const hub = (...args: string[]): Promise<CliResult> =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, [file('./main.ts'), ...args], { env }, (error, stdout, stderr) =>
        resolve({ code: error ? 1 : 0, stdout, stderr }),
      );
    });
  return { dir, start, hub };
}

async function takenPort(t: TestContext): Promise<number> {
  const server = createServer().listen(0, '0.0.0.0');
  t.after(() => server.close());
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** Listens on the test owner socket and returns a function that counts connection attempts. */
async function countOwnerConnections(t: TestContext, dir: string): Promise<() => number> {
  let calls = 0;
  const server = createServer((socket) => {
    calls++;
    socket.destroy();
  }).listen(join(dir, 'hub.sock'));
  t.after(() => server.close());
  await once(server, 'listening');
  return () => calls;
}

test('manages Relays from the command line, and finds a failed request in the logs', async (t) => {
  const { dir, start, hub } = await setup(t);
  assert.match((await hub('relays', 'list')).stderr, /The Hub is not running/);
  const { child } = await start(0);
  const { stdout } = await hub('relays', 'create', 'home', '--json');
  assert.match(JSON.parse(stdout).token, /^pair_/);
  assert.match((await hub('relays', 'list')).stdout, /^home\toffline\tnot paired/);
  const taken = await hub('relays', 'create', 'home');
  assert.equal(taken.code, 1);
  const requestId = /relay_name_taken, requestId ([\w-]+)/.exec(taken.stderr)?.[1];
  assert.match((await hub('logs', '--request', requestId!)).stdout, /http_request_failed.*already exists/);
  assert.match((await hub('identity', 'create')).stderr, /still has its key.+If the key was stolen, do not rotate it/);
  child.kill('SIGTERM');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  await assert.rejects(access(join(dir, 'hub.sock')));
});

test('exits with an error when the port is already in use', async (t) => {
  const { start } = await setup(t);
  const { child, output } = await start(await takenPort(t));
  assert.match(output, /EADDRINUSE/);
  if (child.exitCode === null) {
    await once(child, 'exit');
  }
  assert.equal(child.exitCode, 1);
});

test('CLI rejects unused options and extra operands before contacting the Hub', async (t) => {
  const { dir, hub } = await setup(t);
  const connectionCount = await countOwnerConnections(t, dir);
  const cases = [
    [['tools', 'review', 'files', '--mcp', 'reports'], "error: unknown option '--mcp'"],
    [
      ['users', 'remove', 'reader@example.com', 'extra'],
      "error: too many arguments for 'remove'. Expected 1 argument but got 2: reader@example.com, extra.",
    ],
    [['integrations', 'set', 'cloudflare', '--username', 'unused'], "error: unknown option '--username'"],
    [['integrations', 'set', 'workos', '--url', 'https://unused.example.com'], "error: unknown option '--url'"],
    [
      ['mcps', 'expose', 'files', '--hostname', 'one.example.com', '--hostname', 'two.example.com'],
      "Use '--hostname' only once.",
    ],
  ] as const;
  for (const [args, message] of cases) {
    const result = await hub(...args);
    assert.deepEqual([result.code, result.stderr.trim()], [1, message]);
  }
  const help = await hub('users', 'remove', 'ignored-with-help', '--help', '--json');
  assert.equal(help.code, 0);
  assert.match(help.stdout, /hub users remove/);
  assert.equal(connectionCount(), 0);
});

test('offline identity creation audits exactly one completed change without key material', async (t) => {
  const { dir, hub } = await setup(t);
  assert.deepEqual(JSON.parse((await hub('identity', 'create', '--json')).stdout), { status: 'created' });
  assert.equal((await hub('identity', 'create')).code, 1);
  const lines = await readTestAudit(join(dir, 'logs'));
  assert.equal(lines.length, 1);
  const [entry] = lines;
  assert.deepEqual(
    [entry?.event, entry?.actor, entry?.resourceId, entry?.details],
    ['hub_identity_created', 'local_cli', 'hub', {}],
  );
});

test('invalid command input is refused before opening the owner socket or writing files', async (t) => {
  const { dir, hub } = await setup(t);
  const connectionCount = await countOwnerConnections(t, dir);
  for (const [args, error] of [
    [['clients', 'approv'], /approve/],
    [['clients', 'approve'], /missing required argument 'id'/],
    [['integrations', 'set', 'cloudflare', '--client-id', 'x'], /unknown option '--client-id'/],
    [['users', 'allow', 'a@example.com', '--mcp', '--future-tools'], /--mcp.*start with a dash/],
    [['users', 'allow', 'a@example.com', '--mcp', '--json'], /--mcp.*start with a dash/],
    [['users', 'allow', 'a@example.com', '--mcp=-x'], /--mcp.*start with a dash/],
    [['identity', 'create', 'extra'], /too many arguments/],
    [['identity', 'create', '--unknown\n\u001b[31mred'], /unknown option '--unknown red'/],
    [['backup', 'restore', 'unused', '--replace', '--replace'], /--replace.*only once/],
  ] as const) {
    const result = await hub(...args);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, error);
    assert.equal(result.stderr.trim().split('\n').length, 1);
    assert.equal(result.stderr.includes('\u001b'), false);
  }
  assert.equal(connectionCount(), 0);
  await assert.rejects(access(join(dir, 'hub-identity.json')));
});

function runnableCommands(command: Command, parents: string[]): string[] {
  const path = [...parents, command.name()];
  assert.ok(command.description().trim(), path.join(' '));
  for (const option of command.options) {
    assert.ok(option.description.trim(), `${path.join(' ')} ${option.flags}`);
  }
  for (const argument of command.registeredArguments) {
    assert.ok(argument.description.trim(), `${path.join(' ')} ${argument.name()}`);
  }
  return command.commands.length
    ? command.commands.flatMap((child) => runnableCommands(child, path))
    : [path.slice(1).join(' ')];
}

test('all runnable commands have described arguments and options', () => {
  const program = createHubProgram();

  assert.deepEqual(program.commands.flatMap((command) => runnableCommands(command, ['hub'])).sort(), [
    'activity list',
    'addresses list',
    'addresses repair',
    'backup export',
    'backup restore',
    'clients access',
    'clients approve',
    'clients auto-approve',
    'clients list',
    'clients remove',
    'clients revoke',
    'encryption create',
    'identity create',
    'identity rotate',
    'integrations list',
    'integrations remove',
    'integrations set cloudflare',
    'integrations set keycloak',
    'integrations set loki',
    'integrations set oidc',
    'integrations set workos',
    'keys access',
    'keys create',
    'keys list',
    'keys remove',
    'keys revoke',
    'login-provider change',
    'logs',
    'mcp-tool-groups allow',
    'mcp-tool-groups assign',
    'mcp-tool-groups create',
    'mcp-tool-groups disallow',
    'mcp-tool-groups link disable',
    'mcp-tool-groups link enable',
    'mcp-tool-groups list',
    'mcp-tool-groups remove',
    'mcp-tool-groups show',
    'mcp-tool-groups unassign',
    'mcps add',
    'mcps config',
    'mcps edit',
    'mcps expose',
    'mcps hide',
    'mcps list',
    'mcps log-inputs',
    'mcps remove',
    'mcps uninstall',
    'relays create',
    'relays list',
    'relays pair',
    'relays remove',
    'roles actions',
    'roles change',
    'roles create',
    'roles list',
    'roles remove',
    'setup',
    'tools list',
    'tools pending',
    'tools review',
    'users allow',
    'users invite',
    'users list',
    'users remove',
    'users role',
    'users show',
  ]);
});

test('setup and change help explain client requirements before the provider is tested', async (t) => {
  const { hub } = await setup(t);

  for (const command of [['setup'], ['login-provider', 'change']]) {
    const result = await hub(...command, '--help');

    assert.equal(result.code, 0);
    assert.match(result.stdout, /Before running this command with Keycloak or OIDC/);
    assert.match(result.stdout, /https:\/\/<hub-hostname>\/auth\/callback/);
    assert.match(result.stdout, /Standard flow/);
    assert.match(result.stdout, /PKCE S256 and refresh tokens/);
    assert.doesNotMatch(result.stdout, /Google account/);
  }
});

/** Verifies the literal owner instructions appear only during setup. */
function assertCloudflareSteps(setupText: string, changeText: string): void {
  const expected = `If the Hub is not reachable yet, connect Cloudflare:
  Create an API token at https://dash.cloudflare.com/profile/api-tokens with these permissions, only for example.com:
     Account, Cloudflare One Connector: cloudflared, Edit (or the older name: Cloudflare Tunnel)
     Zone, DNS, Edit
     Zone, Zone, Read
  Run "hub integrations set cloudflare" and enter the token.
  The Hub then creates its tunnel and DNS records itself.`;

  assert.ok(setupText.includes(expected));
  assert.doesNotMatch(changeText, /cloudflare/i);
}

test('WorkOS instructions give the two Hub redirects without requiring a specific sign-in method', () => {
  const publicUrl = 'https://hub.example.com';
  const ownerEmail = 'owner@example.com';

  const setupText = setupChecklist('workos', { publicUrl, ownerEmail });
  const changeText = changeChecklist('workos', publicUrl);

  assertCloudflareSteps(setupText, changeText);

  for (const text of [setupText, changeText]) {
    assert.match(text, /sign-in method for your users, such as Google/);
    assert.match(text, /Initiate login URI to https:\/\/hub.example.com\/auth\/login/);
    assert.match(text, /default redirect URI to https:\/\/hub.example.com\/auth\/callback/);
    assert.doesNotMatch(text, /Dynamic Client Registration|Client ID Metadata|WorkOS addresses|MCP addresses/i);
  }
});

for (const provider of ['keycloak', 'oidc'] as const) {
  test(`${provider} completion lists only the remaining steps`, () => {
    const publicUrl = 'https://hub.example.com';
    const ownerEmail = 'owner@example.com';

    const setupText = setupChecklist(provider, { publicUrl, ownerEmail });
    const changeText = changeChecklist(provider, publicUrl);

    assertCloudflareSteps(setupText, changeText);
    assert.match(changeText, /Start the Hub/);

    for (const text of [setupText, changeText]) {
      assert.match(text, /https:\/\/hub.example.com\/auth\/login/);
      assert.doesNotMatch(text, /callback|redirect URI|PKCE|code flow|WorkOS/);
    }
  });
}

test('C1 acceptance commands show only scoped help or a single diagnostic', async (t) => {
  const { hub } = await setup(t);
  const root = await hub('--help');
  assert.equal(root.code, 0);
  assert.equal(root.stderr, '');
  assert.deepEqual(await hub(), root);
  assert.deepEqual(await hub('help'), root);
  assert.match(root.stdout, /^ {2}clients\s+Manage client apps/m);
  assert.match(root.stdout, /^ {2}setup \[options]\s+Set up the Hub or repair login/m);
  assert.doesNotMatch(root.stdout, /Approve a client app/);

  const clients = await hub('clients', '--help');
  assert.deepEqual([clients.code, clients.stderr], [0, '']);
  assert.match(clients.stdout, /^Usage: hub clients /);
  assert.match(clients.stdout, /^ {2}approve \[options] <id>\s+Unblock a client app/m);
  assert.doesNotMatch(clients.stdout, /integrations|mcp-tool-groups|users|backup/);
  assert.deepEqual(await hub('clients'), { code: 1, stdout: '', stderr: clients.stdout });

  const approve = await hub('clients', 'approve', '--help');
  assert.deepEqual([approve.code, approve.stderr], [0, '']);
  assert.match(approve.stdout, /^Usage: hub clients approve /);
  assert.match(approve.stdout, /^ {2}id\s+Client ID or name from clients list/m);
  assert.match(approve.stdout, /^ {2}--mcp <mcp>\s+MCP name or ID/m);
  assert.match(approve.stdout, /^ {2}--remember-app\s+No effect any more/m);
  assert.deepEqual(await hub('--json', 'clients', 'approve', '--help', '--json'), approve);
  assert.deepEqual(await hub('clients', 'approve', 'first', 'extra', '--unknown', '--json', '-h'), approve);

  const integrations = await hub('integrations', 'set', '--help');
  assert.equal(integrations.code, 0);
  assert.match(integrations.stdout, /^ {2}workos\b/m);
  assert.match(integrations.stdout, /^ {2}cloudflare\b/m);
  assert.match(integrations.stdout, /^ {2}loki\b/m);
  for (const [args, expected] of [
    [['clients', 'approv'], /unknown command 'approv'.*Did you mean approve/],
    [['integrations', 'set', 'cloudflare', '--client-id', 'x'], /unknown option '--client-id'/],
    [['users', 'allow', 'a@example.com', '--mcp', '--future-tools'], /--mcp.*start with a dash/],
  ] as const) {
    const result = await hub(...args);
    assert.deepEqual([result.code, result.stdout], [1, '']);
    assert.match(result.stderr, expected);
    t.diagnostic(`hub ${args.join(' ')} (exit ${result.code})\n${result.stderr.trimEnd()}`);
  }
  t.diagnostic(`hub clients --help (exit ${clients.code})\n${clients.stdout.trimEnd()}`);
  t.diagnostic(`hub clients approve --help (exit ${approve.code})\n${approve.stdout.trimEnd()}`);
});

test('repeated --json works before and after a command and keeps its JSON output', async (t) => {
  const { hub } = await setup(t);
  const after = await hub('roles', 'actions', '--json', '--json');
  const before = await hub('--json', 'roles', 'actions');
  assert.equal(after.code, 0);
  assert.equal(after.stderr, '');
  assert.deepEqual(after, before);
  assert.deepEqual(JSON.parse(after.stdout)['clients.read'], { description: 'Read clients', includes: [] });
});

// "access group" is the old name of "MCP tool group" (BE-90).
test('both commands accepting MCP tool groups collect mixed spellings in input order', async () => {
  for (const [groupName, actionName, operand] of [
    ['users', 'allow', 'a@example.com'],
    ['keys', 'create', 'script'],
  ] as const) {
    const program = createHubProgram();
    const group = program.commands.find((command) => command.name() === groupName);
    const command = group?.commands.find((child) => child.name() === actionName);
    assert.ok(command);
    let calls = 0;
    command.action(() => {
      calls++;
      assert.deepEqual(command.getOptionValue('mcpToolGroup'), ['first', 'second', 'third']);
    });
    await program.parseAsync(
      [groupName, actionName, operand, '--access-group', 'first', '--mcp-tool-group=second', '--access-group=third'],
      { from: 'user' },
    );
    assert.equal(calls, 1);
    assert.doesNotMatch(command.helpInformation(), /--access-group/);
  }
});
