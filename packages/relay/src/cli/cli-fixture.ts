import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

interface RelayCliFixture {
  dir: string;
  relay: (...args: string[]) => SpawnSyncReturns<string>;
  answer: (input: string, ...args: string[]) => SpawnSyncReturns<string>;
}

interface RelayFixtureInvocation {
  dir: string;
  input: string;
  args: string[];
  program?: string;
  cwd?: string;
  tty?: boolean;
}

const cliPath = fileURLToPath(new URL('./main.ts', import.meta.url));
const serviceStub = `data:text/javascript,${encodeURIComponent(`
  import { registerHooks } from 'node:module';
  const service = 'data:text/javascript,' + encodeURIComponent(\`
    export const loginServiceState = async () => 'stopped';
    export const startLoginService = async () => { throw new Error('Unexpected service start'); };
    export const stopLoginService = async () => { throw new Error('Unexpected service stop'); };
  \`);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(specifier === '@exposemcp/relay/service/login-service.ts' ? service : specifier, context);
    },
  });
`)}`;
const ttyStub = `data:text/javascript,${encodeURIComponent("Object.defineProperty(process.stdin, 'isTTY', { value: true });")}`;

/** Runs source CLI commands or bundled backup commands with fixture data and a stubbed source login service. */
export function invokeRelayFixture({
  dir,
  input,
  args,
  program = cliPath,
  cwd,
  tty = false,
}: RelayFixtureInvocation): SpawnSyncReturns<string> {
  if (program !== cliPath && args[0] !== 'backup') {
    throw new Error('Only backup commands may run with the bundled Relay in this fixture.');
  }
  return spawnSync(
    process.execPath,
    ['--import', serviceStub, ...(tty ? ['--import', ttyStub] : []), program, ...args],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, DATA_DIR: dir },
      input: `${input}\n`,
      timeout: program === cliPath ? 5_000 : 20_000,
    },
  );
}

/** Runs the Relay CLI against a new temporary data directory. */
export async function setup(t: TestContext): Promise<RelayCliFixture> {
  const parent = await mkdtemp(join(tmpdir(), 'relay-cli-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'data');
  return {
    dir,
    relay: (...args) => invokeRelayFixture({ dir, input: 'token', args }),
    answer: (input, ...args) => invokeRelayFixture({ dir, input, args, tty: true }),
  };
}
