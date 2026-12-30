import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import type { TestContext } from 'node:test';
import { online, startTestHub, type TestHubOptions } from './start-test-hub.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
type TestResponse = Awaited<ReturnType<TestHub['owner']>>;
interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}
interface CommandFixture extends TestHub {
  cli: (command: string, input?: string) => Promise<CliResult>;
}
interface GroupCommandFixture extends CommandFixture {
  run: (command: string) => Promise<string>;
  list: (key?: string) => Promise<TestResponse>;
}

/** Path of the program that the "hub" command starts. */
const CLI_PROGRAM = new URL('../cli/main.ts', import.meta.url).pathname;

/** Starts a test Hub that the real CLI program reaches over the local socket. */
export async function startCliHub(t: TestContext, options?: TestHubOptions): Promise<CommandFixture> {
  const hub = await startTestHub(t, options);
  await hub.hub.ownerServer.listen({ path: hub.paths.ownerSocket });

  const cli = (command: string, input: string = ''): Promise<CliResult> =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [CLI_PROGRAM, ...command.split(' ')],
        { env: { ...process.env, DATA_DIR: dirname(hub.paths.database) } },
        (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }),
      );
      child.stdin!.end(input);
    });

  return { ...hub, cli };
}

/** Keeps setup on the fake Hub while exercising every access change through the executable. */
export async function startGroupCliHub(t: TestContext): Promise<GroupCommandFixture> {
  const hub = await startCliHub(t);
  await hub.connectRelay('home', [online('files', ['read', 'write']), online('reports', ['view'])]);
  const hostname = 'mcp-files.example.com';
  const run = async (command: string): Promise<string> => {
    const { code, stdout, stderr } = await hub.cli(command);
    assert.equal(code, 0, `${command}: ${stderr}`);
    return stdout.trim();
  };
  await run(`mcps expose files --hostname ${hostname}`);
  const reader = {
    id: 'user_reader',
    email: 'Reader@example.com',
    email_verified: true,
    first_name: 'Test',
    last_name: 'Reader',
  };
  hub.workos.state.users.push(reader);

  let readerToken: string | undefined;
  const list = async (key?: string): Promise<TestResponse> => {
    if (key !== undefined) {
      return hub.mcp(hostname, key, 'tools/list');
    }

    readerToken ??= await hub.tokens.issue(hostname, { sub: 'user_reader' });

    return hub.mcp(hostname, readerToken, 'tools/list');
  };

  return { ...hub, run, list };
}
