#!/usr/bin/env node
import { copyFile, mkdir } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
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
  addCliJsonOption,
  addSingleFlag,
  BACKUP_IDENTITY_WARNING,
  BACKUP_SECRET_WARNING,
  createCliProgram,
  fileSystemModes,
  findLogsByRequestId,
  formatLogEntry,
  managementLevelSchema,
  readSecret,
  runCliProgram,
  singleOptionValue,
} from '@exposemcp/shared';
import { exportRelay, restoreRelay } from './backup.ts';
import { cliErrors } from './cli-errors.ts';

const paths = relayPaths(DATA_DIR);

type RelayCommand = ReturnType<typeof createCliProgram>;

interface RiskOptions {
  acceptRisks?: boolean;
}

interface RestoreOptions {
  replace?: boolean;
}

interface LogOptions {
  request: string;
}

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

/** Copies the Relay executable out of the package cache and starts the service (BE-58). */
async function start(_options: object, command: RelayCommand): Promise<void> {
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
  show(
    command,
    { service: 'running' },
    `The Relay runs, and starts again by itself.\nMCPs: ${paths.config}\nLogs: ${paths.logs}`,
  );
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

/** Prints a Relay command result as formatted JSON or readable text. */
function show(command: RelayCommand, data: object, text: string): void {
  console.log(command.optsWithGlobals().json === true ? JSON.stringify(data, null, 2) : text);
}

/** Pairs with the selected Hub only after accepting the risks. */
async function pair(
  address: string,
  { acceptRisks: accepted = false }: RiskOptions,
  command: RelayCommand,
): Promise<void> {
  if (!address || address.startsWith('-')) {
    throw cliErrors.invalidOperand('address');
  }
  await acceptRisks(accepted, RISKS);
  await mkdir(DATA_DIR, { recursive: true, mode: fileSystemModes.ownerOnlyDirectoryMode });
  const token = await readSecret('Pairing token (hidden): ');
  const { relayId, hubUrl } = await pairWithHub(paths.pairing, address, token);
  show(
    command,
    { relayId, hubUrl },
    `Paired with ${hubUrl} as ${relayId}. A running Relay connects in a few seconds. To start it: npx @exposemcp/relay start`,
  );
}

/** Shows or changes the management level, prompting before a raise. */
async function management(
  argument: string | undefined,
  { acceptRisks: accepted = false }: RiskOptions,
  command: RelayCommand,
): Promise<void> {
  const level = managementLevelSchema.optional().safeParse(argument);
  if (!level.success) {
    throw cliErrors.invalidManagementLevel();
  }
  const pairing = await readPairing(paths.pairing);
  if (!pairing) {
    throw pairingErrors.relayNotPaired();
  }
  const managementLevel = level.data ?? pairing.managementLevel;
  if (level.data === undefined) {
    return show(command, { managementLevel }, `Management level: ${managementLevel}.`);
  }
  const { options } = managementLevelSchema;
  if (managementLevel !== 'off' && options.indexOf(managementLevel) > options.indexOf(pairing.managementLevel)) {
    await acceptRisks(accepted, MANAGEMENT_RISKS[managementLevel]);
  }
  await saveManagementLevel(paths.pairing, managementLevel);
  show(
    command,
    { managementLevel },
    `Management level: ${managementLevel}. A running Relay applies it in a few seconds.`,
  );
}

/** Stops the service and disables automatic starts. */
async function stop(_options: object, command: RelayCommand): Promise<void> {
  await stopLoginService();
  show(command, { service: 'stopped' }, 'The Relay stopped, and does not start again by itself.');
}

/** Shows the login service and pairing status. */
async function status(_options: object, command: RelayCommand): Promise<void> {
  const service = await loginServiceState();
  const text = describeService(service);
  const pairing = await readPairing(paths.pairing);
  if (!pairing) {
    return show(command, { service, status: 'not_paired' }, `${text}\nThis Relay is not paired.`);
  }
  const { relayId, hubUrl, managementLevel } = pairing;
  show(
    command,
    { service, status: 'paired', relayId, hubUrl, managementLevel },
    `${text}\nPaired with ${hubUrl} as ${relayId}.\nManagement level: ${managementLevel}.`,
  );
}

/** Changes the Relay key without a new pairing. */
async function rotate(_options: object, command: RelayCommand): Promise<void> {
  await rotateRelayKey(paths.pairing);
  show(command, { status: 'changed' }, 'Changed the key. The Relay connects again in a few seconds.');
}

/** Shows the request log in the shared human-readable format or as one JSON array. */
async function logs({ request }: LogOptions, command: RelayCommand): Promise<void> {
  const entries = await findLogsByRequestId(paths.logs, request);
  show(command, entries, entries.map(formatLogEntry).join('\n') || 'There are no log lines for this request.');
}

/** Writes an encrypted Relay export and reports its path and warning. */
async function exportBackup(file: string | undefined, _options: object, command: RelayCommand): Promise<void> {
  if (file?.startsWith('-')) {
    throw cliErrors.invalidOperand('file');
  }
  const exported = await exportRelay(paths, file);
  show(
    command,
    { file: exported, warning: BACKUP_SECRET_WARNING },
    `Exported to ${exported}\n${BACKUP_SECRET_WARNING}`,
  );
}

/** Restores an encrypted Relay export and reports any preserved data or warnings. */
async function restoreBackup(file: string, { replace = false }: RestoreOptions, command: RelayCommand): Promise<void> {
  if (!file || file.startsWith('-')) {
    throw cliErrors.invalidOperand('file');
  }
  const { saved, warnings, skippedManagementLevel } = await restoreRelay(paths, file, replace);
  show(
    command,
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

const program = createCliProgram('npx @exposemcp/relay').enablePositionalOptions();
program.addHelpText('after', `\nMCPs: ${paths.config}\nSecrets for references such as \${GRAFANA_TOKEN}: ${paths.env}`);

const pairCommand = addCliJsonOption(program.command('pair').description('Pair with a Hub or replace a lost key'))
  .argument('<address>', 'Address of the Hub')
  .addHelpText(
    'after',
    '\nGet the pairing token from "hub relays create" or "hub relays pair". Pairing again sets management to off.',
  );
const managementCommand = addCliJsonOption(
  program.command('management').description('Show or change the management level'),
).argument('[level]', 'Management level: off, url or all');
for (const command of [pairCommand, managementCommand]) {
  addSingleFlag(command, command.createOption('--accept-risks', 'Accept the risks without asking for confirmation'));
}
pairCommand.action(pair);
managementCommand.action(management);

addCliJsonOption(program.command('start').description('Start the Relay and enable automatic starts'))
  .addHelpText(
    'after',
    '\nStarts at login on macOS or at boot on Linux. Run start again after updating Node.js.\n' +
      'To update the Relay: npx @exposemcp/relay@latest start',
  )
  .action(start);
addCliJsonOption(program.command('stop').description('Stop the Relay and disable automatic starts')).action(stop);
addCliJsonOption(program.command('run').description('Run the Relay in this terminal')).action(runRelay);
addCliJsonOption(program.command('status').description('Show the Relay service, Hub and management level')).action(
  status,
);

const identity = program.command('identity').description('Manage this Relay’s identity');
addCliJsonOption(identity.command('rotate').description('Change the Relay key without pairing again')).action(rotate);

addCliJsonOption(program.command('logs').description('Show log lines for one request'))
  .requiredOption('--request <id>', 'Request ID', (value: string, previous: string | undefined): string => {
    if (!value) {
      throw cliErrors.requestIdRequired();
    }
    return singleOptionValue('--request', value, previous);
  })
  .action(logs);

const backup = program.command('backup').description('Export or restore encrypted Relay backups');
addCliJsonOption(backup.command('export').description('Export Relay settings and keys to an encrypted file'))
  .argument('[file]', 'Output file; defaults to a dated file in the current directory')
  .action(exportBackup);
const restore = addCliJsonOption(backup.command('restore').description('Restore an encrypted Relay export')).argument(
  '<file>',
  'Encrypted Relay export file',
);
addSingleFlag(restore, restore.createOption('--replace', 'Replace existing Relay files')).action(restoreBackup);

await runCliProgram(program, process.argv.slice(2));
