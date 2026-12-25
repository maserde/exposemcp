#!/usr/bin/env node
import { copyFile, mkdir } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findLogsByRequestId, readSecret } from '@exposemcp/shared';
import { pairWithHub, readPairing, rotateRelayKey } from '../pairing/pairing.ts';
import { DATA_DIR, relayPaths } from '../paths.ts';
import { runRelay } from '../run-relay.ts';
import {
  LINUX_UNIT,
  type LoginServiceState,
  loginServiceState,
  startLoginService,
  stopLoginService,
} from '../service/login-service.ts';

const paths = relayPaths(DATA_DIR);

const HELP = `Usage: npx @exposemcp/relay <command>

  pair <hub address>   Pair with a Hub, or replace a lost key. It asks for the token from "hub relays create" or "hub relays pair".
                       Add --accept-risks to skip the question about the risks
  start                Start the Relay now, and at every login (macOS) or boot (Linux). Run it again after an update of Node.js.
                       To update the Relay: npx @exposemcp/relay@latest start
  stop                 Stop the Relay, and do not start it again by itself
  run                  Run the Relay in this terminal
  status               Show if the Relay runs, and its Hub
  identity rotate      Change the key pair of this Relay. No new pairing is needed
  logs --request <id>  Show all log lines of one request

Add --json to get the result as JSON.
MCPs: ${paths.config}
Secrets for references such as \${GRAFANA_TOKEN}: ${paths.env}`;

const RISKS = `Read this before you connect this machine to a Hub:

- Every MCP in mcp.json runs as your user. It can read and change everything that you can, such as SSH keys, .env files,
  Docker and the secrets of other MCPs. This is also true for a harmful package.
- If the Hub exposes a terminal MCP, everyone with access to it controls your user account. Only the Hub protects this access.
- If the Hub runs on this machine too, a terminal MCP can also change the Hub.

The Hub can never add an MCP or change a command. Only someone on this machine can do that.
`;

/** The owner of the machine takes the risk, so they must see it once (BE-53). */
async function acceptRisks(accepted: boolean): Promise<void> {
  if (accepted) {
    return;
  }
  console.error(RISKS);
  if (!process.stdin.isTTY) {
    throw new Error('Nothing was changed. Add --accept-risks if you accept this.');
  }
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await terminal.question('Type "yes" if you accept this: ');
  terminal.close();
  if (answer.trim().toLowerCase() !== 'yes') {
    throw new Error('Nothing was changed.');
  }
}

/**
 * `npx` runs this file from a cache that can be deleted at any time, so the service runs its own copy (BE-58).
 * This works because the built file contains all its libraries.
 */
async function start(): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await copyFile(fileURLToPath(import.meta.url), paths.program);
  const { LOG_LEVEL } = process.env;
  // npx adds folders of its cache and of the current project, which the MCPs must not use.
  const PATH = (process.env.PATH ?? '')
    .split(delimiter)
    .filter((folder) => !folder.includes('node_modules'))
    .join(delimiter);
  await startLoginService({
    command: [process.execPath, paths.program, 'run'],
    env: { PATH, DATA_DIR, ...(LOG_LEVEL && { LOG_LEVEL }) },
    errorFile: paths.serviceErrors,
  });
}

/** The state of the service in words. For a Relay that crashes, it also shows where to find the reason. */
function describeService(state: LoginServiceState): string {
  if (state !== 'restarting') {
    return `Service: ${state}.`;
  }
  const errors = process.platform === 'linux' ? `journalctl --user -u ${LINUX_UNIT}` : paths.serviceErrors;
  return `Service: restarting, because the Relay stopped by itself. If this does not end, look for the reason here:
  ${errors}
  ${paths.logs}`;
}

/** Dispatch one Relay CLI command. */
async function run(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'accept-risks': { type: 'boolean', default: false },
      json: { type: 'boolean' },
      request: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, argument] = values.help ? [] : positionals;
  const show = (data: object, text: string) => console.log(values.json ? JSON.stringify(data, null, 2) : text);
  if (command === 'run') {
    return runRelay();
  }
  if (command === 'start') {
    await start();
    return show(
      { service: 'running' },
      `The Relay runs, and starts again by itself.\nMCPs: ${paths.config}\nLogs: ${paths.logs}`,
    );
  }
  if (command === 'stop') {
    await stopLoginService();
    return show({ service: 'stopped' }, 'The Relay stopped, and does not start again by itself.');
  }
  if (command === 'pair' && argument) {
    await acceptRisks(values['accept-risks']);
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const token = await readSecret('Pairing token (hidden): ');
    const { relayId, hubUrl } = await pairWithHub(paths.pairing, argument, token);
    return show(
      { relayId, hubUrl },
      `Paired with ${hubUrl} as ${relayId}. A running Relay connects in a few seconds. To start it: npx @exposemcp/relay start`,
    );
  }
  if (command === 'status') {
    const service = await loginServiceState();
    const text = describeService(service);
    const pairing = await readPairing(paths.pairing);
    if (!pairing) {
      return show({ service, status: 'not_paired' }, `${text}\nThis Relay is not paired.`);
    }
    const { relayId, hubUrl } = pairing;
    return show({ service, status: 'paired', relayId, hubUrl }, `${text}\nPaired with ${hubUrl} as ${relayId}.`);
  }
  if (command === 'identity' && argument === 'rotate') {
    await rotateRelayKey(paths.pairing);
    return show({ status: 'changed' }, 'Changed the key. The Relay connects again in a few seconds.');
  }
  if (command === 'logs' && values.request) {
    const entries = await findLogsByRequestId(paths.logs, values.request);
    return show(
      entries,
      entries.map((entry) => JSON.stringify(entry)).join('\n') || 'There are no log lines for this request.',
    );
  }
  console.log(HELP);
  if (command) {
    process.exitCode = 1;
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
