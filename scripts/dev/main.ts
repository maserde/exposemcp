import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { startDummyMcp } from '@exposemcp/dummy-mcp/start-dummy-mcp.ts';
import { z } from 'zod';
import { cleanCloudflare, prepareKeycloakTunnel } from './cloudflare.ts';
import { DevContainers, run } from './containers.ts';
import { KEYCLOAK_CLIENT_ID, keycloakIssuer, startKeycloak } from './keycloak.ts';
import {
  type DevSettings,
  type DevState,
  devAddresses,
  HUB_FOLDER,
  PERSON_EMAIL,
  prepareSettings,
  RELAY_FOLDER,
  ROOT,
  readOrCreateState,
  readSettings,
  readState,
  STATE_FILE,
  saveState,
} from './settings.ts';
import { cleanWorkOs, prepareWorkOs, workOsSettings } from './workos.ts';

const MCP_NAMES = ['dev-one', 'dev-two'];
const MCP_PORT = 9101;
/** Fixed, because the Hub sends the traffic of its tunnel to this port. */
const HUB_PORT = 8080;
const RELAY_NAME = 'dev';
const LOCAL_HOST = '127.0.0.1';

const HUB_SERVER = join(ROOT, 'packages/hub/src/main.ts');
const HUB_PROGRAM = join(ROOT, 'packages/hub/src/cli/main.ts');
const HUB_ENV = { DATA_DIR: HUB_FOLDER, TUNNEL_DIR: HUB_FOLDER, PORT: String(HUB_PORT) };
const RELAY_PROGRAM = join(ROOT, 'packages/relay/src/cli/main.ts');
const RELAY_ENV = { DATA_DIR: RELAY_FOLDER };

const DNS_DELAY_MS = 5_000;
const WAIT_STEP_MS = 3_000;
const WAIT_LIMIT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 5_000;

const providerSchema = z.enum(['keycloak', 'workos'], 'Use PROVIDER=keycloak or PROVIDER=workos');
const addressesSchema = z.array(z.object({ type: z.string(), name: z.string() }));
const mcpsSchema = z.array(z.object({ name: z.string(), status: z.string(), exposed: z.boolean() }));
const relaysSchema = z.array(z.object({ name: z.string() }));
const pairingSchema = z.object({ token: z.string().min(1) });

type Provider = z.infer<typeof providerSchema>;

interface DevSetup {
  settings: DevSettings;
  state: DevState;
  containers: DevContainers;
}

/** In "dev", a program shows its messages and only this process stops it, so Ctrl+C cannot stop it twice. */
type ProgramMode = 'setup' | 'dev';

/** The options and the secret that "hub setup" and "hub login-provider change" both need. */
interface ProviderLogin {
  options: string[];
  secret: string;
}

/** Reads the settings and what "make setup" created, for one command. */
function openDevSetup(): DevSetup {
  const settings = readSettings();
  const state = readState();

  return { settings, state, containers: new DevContainers(settings, state) };
}

/** Checks if a program on this computer accepts connections on a port. */
async function isPortUsed(port: number): Promise<boolean> {
  const socket = connect({ port, host: LOCAL_HOST });
  try {
    await once(socket, 'connect');
    return true;
  } catch {
    return false;
  } finally {
    socket.destroy();
  }
}

/** Refuses to continue next to another Hub, because both would use the same port and maybe the same data. */
async function requireFreePorts(): Promise<void> {
  for (const port of [HUB_PORT, MCP_PORT]) {
    if (await isPortUsed(port)) {
      throw new Error(`Another program uses port ${port}. Stop it first, for example "make dev" or "make dev-hub".`);
    }
  }
}

/** Runs a command of the development Hub and returns its output. */
async function hub(args: string[], input = ''): Promise<string> {
  return run(process.execPath, [HUB_PROGRAM, ...args], { input, env: HUB_ENV, capture: true });
}

/** Repeats a check until it succeeds, and names what was missing after the limit. */
async function waitFor(what: string, check: () => Promise<boolean>): Promise<void> {
  console.log(`Waiting for ${what} ...`);
  const end = Date.now() + WAIT_LIMIT_MS;
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error(`Gave up waiting for ${what} after ${WAIT_LIMIT_MS / 1000} seconds.`);
    }
    await delay(WAIT_STEP_MS);
  }
}

/** Checks if an address answers without an error. */
async function isAnswering(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })).ok;
  } catch {
    return false;
  }
}

/** Waits until a public address answers through Cloudflare. */
async function waitForAddress(url: string): Promise<void> {
  // A lookup before the new DNS record is ready makes this computer remember for minutes that the name does not exist.
  await delay(DNS_DELAY_MS);
  await waitFor(url, () => isAnswering(url));
}

/** Creates what a login provider needs, and returns how the Hub connects to it. */
async function prepareProvider(provider: Provider, { settings, state, containers }: DevSetup): Promise<ProviderLogin> {
  if (provider === 'workos') {
    const { clientId, authkitUrl, apiKey } = workOsSettings(settings);
    await prepareWorkOs(settings, state);

    return {
      options: ['--provider', 'workos', '--client-id', clientId, '--authkit-url', authkitUrl],
      secret: apiKey,
    };
  }

  await prepareKeycloakTunnel(settings, state);
  await startKeycloak(containers, settings);
  const issuer = keycloakIssuer(settings);
  await waitForAddress(`${issuer}/.well-known/openid-configuration`);

  return {
    options: ['--provider', 'keycloak', '--client-id', KEYCLOAK_CLIENT_ID, '--issuer-url', issuer],
    secret: settings.DEV_KEYCLOAK_CLIENT_SECRET,
  };
}

/** Starts a program of this repository from the source. During the setup, its messages are only in its log files. */
function startProgram(args: string[], env: NodeJS.ProcessEnv, mode: ProgramMode): ChildProcess {
  return spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', mode === 'dev' ? 'inherit' : 'ignore', 'inherit'],
    detached: mode === 'dev',
  });
}

/** Checks if a program has not ended yet. */
function isRunning({ exitCode, signalCode }: ChildProcess): boolean {
  return exitCode === null && signalCode === null;
}

/** Stops a program and waits for its end. */
async function stopProgram(program: ChildProcess): Promise<void> {
  if (isRunning(program)) {
    const closed = once(program, 'close');
    program.kill('SIGTERM');
    await closed;
  }
}

/** Starts the Relay from the source. */
function startRelay(mode: ProgramMode): ChildProcess {
  return startProgram([RELAY_PROGRAM, 'run'], RELAY_ENV, mode);
}

/** Starts the Hub from the source and waits until it answers. */
async function startHub(mode: ProgramMode): Promise<ChildProcess> {
  const program = startProgram([HUB_SERVER], HUB_ENV, mode);
  try {
    await waitFor('the Hub', async () => {
      if (!isRunning(program)) {
        throw new Error(`The Hub stopped. The reason is in ${join(HUB_FOLDER, 'logs')}.`);
      }
      return isAnswering(`http://${LOCAL_HOST}:${HUB_PORT}/health`);
    });
  } catch (error) {
    await stopProgram(program);
    throw error;
  }

  return program;
}

/** Pairs the Relay once and gives it the test MCPs. */
async function pairRelay({ settings }: DevSetup): Promise<void> {
  if (existsSync(join(RELAY_FOLDER, 'relay.json'))) {
    return;
  }

  mkdirSync(RELAY_FOLDER, { recursive: true, mode: 0o700 });
  const mcp = { url: `http://${LOCAL_HOST}:${MCP_PORT}/mcp` };
  const mcpServers = Object.fromEntries(MCP_NAMES.map((name) => [name, mcp]));
  writeFileSync(join(RELAY_FOLDER, 'mcp.json'), JSON.stringify({ mcpServers }, null, 2));

  const relays = relaysSchema.parse(JSON.parse(await hub(['relays', 'list', '--json'])));
  const command = relays.some(({ name }) => name === RELAY_NAME) ? 'pair' : 'create';
  const { token } = pairingSchema.parse(JSON.parse(await hub(['relays', command, RELAY_NAME, '--json'])));
  const { hubUrl } = devAddresses(settings.DEV_DOMAIN);
  await run(process.execPath, [RELAY_PROGRAM, 'pair', hubUrl, '--accept-risks'], {
    input: `${token}\n`,
    env: RELAY_ENV,
  });
}

/** Exposes the test MCPs, with the Relay running only for this step. */
async function exposeMcps(): Promise<void> {
  const dummy = await startDummyMcp({ port: MCP_PORT });
  const relay = startRelay('setup');
  try {
    const list = async (): Promise<z.infer<typeof mcpsSchema>> =>
      mcpsSchema.parse(JSON.parse(await hub(['mcps', 'list', '--json'])));
    await waitFor('the test MCPs', async () => {
      const online = (await list()).filter(({ status }) => status === 'online').map(({ name }) => name);
      return MCP_NAMES.every((name) => online.includes(name));
    });

    for (const { name, exposed } of await list()) {
      if (!exposed) {
        await hub(['mcps', 'expose', name]);
      }
    }
  } finally {
    await stopProgram(relay);
    await dummy.close();
  }
}

/** Shows the addresses and logins that a person needs for the tests. */
function showSummary({ settings, state }: DevSetup): void {
  const { hubUrl } = devAddresses(settings.DEV_DOMAIN);
  console.log(`
Hub login:  ${hubUrl}/auth/login
MCPs:       ${MCP_NAMES.map((name) => `https://mcp-${name}.${settings.DEV_DOMAIN}/mcp`).join('\n            ')}
Owner:      ${settings.DEV_OWNER_EMAIL}
Person:     ${PERSON_EMAIL} (not on the users list)
Password:   DEV_USER_PASSWORD in .env, for both`);

  if (state.keycloakTunnel) {
    console.log(`Keycloak:   ${devAddresses(settings.DEV_DOMAIN).keycloakUrl}/admin
            User ${settings.DEV_KEYCLOAK_ADMIN_USERNAME}, password DEV_KEYCLOAK_ADMIN_PASSWORD in .env`);
  }
}

/** Saves the name of the tunnel that the Hub created, so "make clean" can delete it. */
async function rememberHubTunnel(state: DevState): Promise<void> {
  const addresses = addressesSchema.parse(JSON.parse(await hub(['addresses', 'list', '--json'])));
  const tunnelName = addresses.find(({ type }) => type === 'tunnel')?.name;
  if (!tunnelName) {
    throw new Error(`The Hub created no tunnel. The reason is in ${join(HUB_FOLDER, 'logs')}.`);
  }
  state.hubTunnelName = tunnelName;
  saveState(state);
}

/** Saves the login provider and the Cloudflare token in the running Hub, which then creates its tunnel. */
async function configureHub({ settings, state }: DevSetup, login: ProviderLogin): Promise<void> {
  const { hubUrl } = devAddresses(settings.DEV_DOMAIN);
  await hub(['setup', '--url', hubUrl, '--email', settings.DEV_OWNER_EMAIL, ...login.options], `${login.secret}\n`);

  try {
    await hub(['integrations', 'set', 'cloudflare'], `${settings.DEV_CLOUDFLARE_API_TOKEN}\n`);
  } finally {
    // The Hub can create the tunnel and then fail at a DNS record.
    await rememberHubTunnel(state);
  }
}

/** Creates everything that "make dev" needs. It can run again after a failure. */
async function setup(provider: Provider): Promise<void> {
  await requireFreePorts();
  const settings = prepareSettings();
  const state = readOrCreateState();
  const containers = new DevContainers(settings, state);
  const dev = { settings, state, containers };

  try {
    const login = await prepareProvider(provider, dev);
    const server = await startHub('setup');
    try {
      await configureHub(dev, login);
      await containers.compose(['up', '--detach', 'hub-tunnel']);
      await waitForAddress(`${devAddresses(settings.DEV_DOMAIN).hubUrl}/health`);
      await pairRelay(dev);
      await exposeMcps();
    } finally {
      await stopProgram(server);
    }
  } finally {
    await containers.compose(['stop']);
  }
  console.log('\nThe setup is ready. Start everything with "make dev".');
}

/** Runs everything until Ctrl+C. The data stays for the next start. */
async function dev(): Promise<void> {
  const setupResult = openDevSetup();
  const { settings, state, containers } = setupResult;
  if (!state.hubTunnelName) {
    throw new Error('The setup is not complete. Run "make setup" again.');
  }
  await requireFreePorts();

  // This process must stay after Ctrl+C or a closed terminal, to stop the programs and the containers.
  const stopping = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => stopping.abort());
  }

  const programs: ChildProcess[] = [];
  const dummy = await startDummyMcp({ port: MCP_PORT });
  try {
    if (state.keycloakTunnel) {
      await startKeycloak(containers, settings);
    }
    programs.push(await startHub('dev'));
    await containers.compose(['up', '--detach', 'hub-tunnel', 'postgres']);
    programs.push(startRelay('dev'));

    const isReady = !stopping.signal.aborted && programs.every(isRunning);
    if (isReady) {
      showSummary(setupResult);
      console.log('\nPress Ctrl+C to stop everything.\n');
      await Promise.race([once(stopping.signal, 'abort'), ...programs.map((program) => once(program, 'close'))]);
    }
    if (!stopping.signal.aborted) {
      throw new Error('The Hub or the Relay stopped. The reason is in the messages above.');
    }
  } finally {
    await Promise.all(programs.map(stopProgram));
    await dummy.close();
    await containers.compose(['stop']);
  }
}

/** Changes the login provider of the development Hub. This ends all logins and approvals there. */
async function changeProvider(provider: Provider): Promise<void> {
  const setupResult = openDevSetup();
  const { settings, containers } = setupResult;
  await requireFreePorts();

  try {
    const login = await prepareProvider(provider, setupResult);
    const { hubHost } = devAddresses(settings.DEV_DOMAIN);
    await hub(['login-provider', 'change', ...login.options], `${login.secret}\n${hubHost}\n`);
  } finally {
    await containers.compose(['stop']);
  }
  console.log(`\nThe Hub now uses ${provider}. Start everything with "make dev".`);
}

/** Deletes everything that the setup created, after a confirmation. The .env file stays. */
async function clean(): Promise<void> {
  const { settings, state, containers } = openDevSetup();
  await requireFreePorts();
  console.log(`This deletes the development setup for ${settings.DEV_DOMAIN}:
  - its tunnels and their DNS records at Cloudflare
  - ${state.workosUserIds.length} test users and the redirect address that the setup created at WorkOS
  - its containers, with Keycloak and its users
  - all data of the development Hub and Relay, in ${HUB_FOLDER} and ${RELAY_FOLDER}`);

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question(`Type ${settings.DEV_DOMAIN} to confirm: `);
  terminal.close();
  if (answer.trim() !== settings.DEV_DOMAIN) {
    throw new Error('The domain did not match. Nothing was deleted.');
  }

  // Cloudflare refuses to delete a tunnel that is still connected.
  await containers.compose(['stop']);
  await cleanCloudflare(settings, state);
  await cleanWorkOs(settings, state);
  await containers.compose(['down', '--volumes', '--remove-orphans']);
  for (const path of [HUB_FOLDER, RELAY_FOLDER, STATE_FILE]) {
    rmSync(path, { recursive: true, force: true });
  }
  console.log('Deleted. The .env file stays, with your tokens.');
}

/** Runs the command named by the Makefile. */
async function main([command, provider]: string[]): Promise<void> {
  switch (command) {
    case 'setup':
      return setup(providerSchema.parse(provider));
    case 'dev':
      return dev();
    case 'provider':
      return changeProvider(providerSchema.parse(provider));
    case 'clean':
      return clean();
    default:
      throw new Error('Use "make setup", "make dev", "make provider" or "make clean".');
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
