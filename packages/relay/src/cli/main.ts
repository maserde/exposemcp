#!/usr/bin/env node
import { copyFile, mkdir } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pairWithHub, readPairing, rotateRelayKey, saveManagementLevel } from '@exposemcp/relay/pairing/pairing.ts';
import { pairingErrors } from '@exposemcp/relay/pairing/pairing-errors.ts';
import { DATA_DIR, relayPaths } from '@exposemcp/relay/paths.ts';
import { runRelay } from '@exposemcp/relay/run-relay.ts';
import {
  type LoginServiceState,
  loginServiceState,
  startLoginService,
  stopLoginService,
} from '@exposemcp/relay/service/login-service.ts';
import { serviceIdentifiers } from '@exposemcp/relay/service/service-constants.ts';
import {
  BACKUP_IDENTITY_WARNING,
  BACKUP_SECRET_WARNING,
  fileSystemModes,
  findLogsByRequestId,
  managementLevelSchema,
  readSecret,
} from '@exposemcp/shared';
import { exportRelay, restoreRelay } from './backup.ts';
import { cliErrors } from './cli-errors.ts';

const paths = relayPaths(DATA_DIR);

const HELP = `Usage: npx @exposemcp/relay <command>

  pair <hub address>   Pair with a Hub, or replace a lost key. It asks for the token from "hub relays create" or "hub relays pair".
                       Add --accept-risks to skip the question about the risks. Pairing again sets management to off.
  management [off|url|all] Show or change the management level. Add --accept-risks to skip the question when raising it.
  start                Start the Relay now, and at every login (macOS) or boot (Linux). Run it again after an update of Node.js.
                       To update the Relay: npx @exposemcp/relay@latest start
  stop                 Stop the Relay, and do not start it again by itself
  run                  Run the Relay in this terminal
  status               Show if the Relay runs, its Hub and its management level
  identity rotate      Change the key pair of this Relay. No new pairing is needed
  logs --request <id>  Show all log lines of one request
  backup export [file] Export Relay settings and keys to an encrypted file
  backup restore <file> [--replace] Restore an encrypted Relay export

Add --json to get the result as JSON.
MCPs: ${paths.config}
Secrets for references such as \${GRAFANA_TOKEN}: ${paths.env}`;

const RISKS = `Read this before you connect this machine to a Hub:

- Every MCP in mcp.json runs as your user. It can read and change everything that you can, such as SSH keys, .env files,
  Docker and the secrets of other MCPs. This is also true for a harmful package.
- If the Hub exposes a terminal MCP, everyone with access to it controls your user account. Only the Hub protects this access.
- If the Hub runs on this machine too, a terminal MCP can also change the Hub.

The Hub cannot add or change an MCP unless someone on this machine allows it with npx @exposemcp/relay management.
`;

const MANAGEMENT_RISKS = {
  url: `The Hub can add, change and remove MCPs with an address.
A compromised Hub can make this Relay connect to addresses in its network.
It cannot run programs through this level.`,
  all: `The Hub can add, change and remove all MCPs, including those that run a command.
Whoever controls the Hub or the owner's login can run programs as your user, read all files and secrets of that user,
and reach addresses in the Relay's network.
Encryption of secrets does not prevent this. Use url if you do not need command MCPs.`,
};

/** Asks the owner to accept the risks before pairing or raising the management level. */
async function acceptRisks(accepted: boolean, risks: string): Promise<void> {
  if (accepted) {
    return;
  }
  console.error(risks);
  if (!process.stdin.isTTY) {
    throw cliErrors.riskFlagRequired();
  }
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await terminal.question('Type "yes" if you accept this: ');
  terminal.close();
  if (answer.trim().toLowerCase() !== 'yes') {
    throw cliErrors.risksNotAccepted();
  }
}

/** Copies the Relay executable out of the temporary package cache before registering it as a service (BE-58). */
async function start(): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true, mode: fileSystemModes.ownerOnlyDirectoryMode });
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
  const errors =
    process.platform === 'linux' ? `journalctl --user -u ${serviceIdentifiers.linuxUnit}` : paths.serviceErrors;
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
      replace: { type: 'boolean' },
      request: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, argument, file, ...extra] = values.help ? [] : positionals;
  if (values.replace && !(positionals[0] === 'backup' && positionals[1] === 'restore')) {
    throw cliErrors.unexpectedReplaceOption();
  }
  /** Prints a Relay command result as formatted JSON or readable text. */
  const show = (data: object, text: string): void => console.log(values.json ? JSON.stringify(data, null, 2) : text);
  if (command === 'backup' && argument === 'export' && extra.length === 0) {
    const exported = await exportRelay(paths, file);
    return show(
      { file: exported, warning: BACKUP_SECRET_WARNING },
      `Exported to ${exported}\n${BACKUP_SECRET_WARNING}`,
    );
  }
  if (command === 'backup' && argument === 'restore' && file && extra.length === 0) {
    const { saved, warnings, skippedManagementLevel } = await restoreRelay(paths, file, values.replace ?? false);
    return show(
      { status: 'restored', saved, warning: BACKUP_IDENTITY_WARNING, warnings, skippedManagementLevel },
      [
        `Restored the Relay.${saved ? ` Old files: ${saved}` : ''}`,
        BACKUP_IDENTITY_WARNING,
        ...(skippedManagementLevel
          ? [
              `The management level "${skippedManagementLevel}" was not restored. To allow it: npx @exposemcp/relay management ${skippedManagementLevel}`,
            ]
          : []),
        ...warnings.map(({ name, message }) => `Warning: MCP ${JSON.stringify(name)}: ${message}`),
      ].join('\n'),
    );
  }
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
    await acceptRisks(values['accept-risks'], RISKS);
    await mkdir(DATA_DIR, { recursive: true, mode: fileSystemModes.ownerOnlyDirectoryMode });
    const token = await readSecret('Pairing token (hidden): ');
    const { relayId, hubUrl } = await pairWithHub(paths.pairing, argument, token);
    return show(
      { relayId, hubUrl },
      `Paired with ${hubUrl} as ${relayId}. A running Relay connects in a few seconds. To start it: npx @exposemcp/relay start`,
    );
  }
  if (command === 'management') {
    const level = managementLevelSchema.optional().safeParse(argument);
    if (!level.success || file !== undefined) {
      throw cliErrors.invalidManagementLevel();
    }
    const pairing = await readPairing(paths.pairing);
    if (!pairing) {
      throw pairingErrors.relayNotPaired();
    }
    const managementLevel = level.data ?? pairing.managementLevel;
    if (level.data === undefined) {
      return show({ managementLevel }, `Management level: ${managementLevel}.`);
    }
    const { options } = managementLevelSchema;
    if (managementLevel !== 'off' && options.indexOf(managementLevel) > options.indexOf(pairing.managementLevel)) {
      await acceptRisks(values['accept-risks'], MANAGEMENT_RISKS[managementLevel]);
    }
    await saveManagementLevel(paths.pairing, managementLevel);
    return show(
      { managementLevel },
      `Management level: ${managementLevel}. A running Relay applies it in a few seconds.`,
    );
  }
  if (command === 'status') {
    const service = await loginServiceState();
    const text = describeService(service);
    const pairing = await readPairing(paths.pairing);
    if (!pairing) {
      return show({ service, status: 'not_paired' }, `${text}\nThis Relay is not paired.`);
    }
    const { relayId, hubUrl, managementLevel } = pairing;
    return show(
      { service, status: 'paired', relayId, hubUrl, managementLevel },
      `${text}\nPaired with ${hubUrl} as ${relayId}.\nManagement level: ${managementLevel}.`,
    );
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
