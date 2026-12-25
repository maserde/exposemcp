#!/usr/bin/env node
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import {
  closeOnStop,
  createLogger,
  mcpNameSchema,
  RUNNER_PORT,
  readSecret,
  startLogCleanup,
} from '@mcp-platform/shared';
import { type Approval, ApprovalStore, type Program, RequestStore } from './approvals.ts';
import { install, uninstall } from './install.ts';
import { findUser, SEPARATE_USER } from './os-user.ts';
import { pairWithRelay, readPairing } from './pairing.ts';
import { PROGRAM, runnerPaths } from './paths.ts';
import { RunnerService } from './service.ts';
import { checkFolder, shareFolder, unshareFolder } from './shared-folder.ts';
import { isRunning } from './system-service.ts';

const HELP = `Usage: sudo ${PROGRAM} <command>

  install                    Install or update the protected copy and its service
  uninstall                  Remove the service, all approvals, and everything else that the installation created
  pair [--port <port>]       Pair with the Relay on this machine. It asks for the token from "relay runner pair"
  status                     Show the service and the pairing
  approve <mcp>              Approve the program that this MCP wants to start
    --allow <folder>         Share one folder with it. Can be used several times
    --allow-port <port>      Let it use one program on this machine. Can be used several times
    --as-user <name>         Run it as this user, not as the separate user
  revoke <mcp>               Remove an approval. The MCP stops
  approvals                  List the approvals, and the programs that wait for one

Add --json to get the result as JSON, and --yes to answer every question with yes.`;

const paths = runnerPaths();
const approvals = new ApprovalStore(paths.approvals);
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    allow: { type: 'string', multiple: true, default: [] },
    'allow-port': { type: 'string', multiple: true, default: [] },
    'as-user': { type: 'string' },
    port: { type: 'string', default: String(RUNNER_PORT) },
    yes: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const show = (data: object, text: string) => console.log(values.json ? JSON.stringify(data, null, 2) : text);

/** The text comes from the Relay. Other characters could hide a part of the command in the terminal. */
const printable = (text: string) =>
  JSON.stringify(text).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

const describe = ({ command, args, envNames }: Program) =>
  [
    `  Program:   ${printable(command)}`,
    ...args.map((arg, index) => `  ${index === 0 ? 'Arguments:' : '          '} ${printable(arg)}`),
    ...(envNames.length > 0 ? [`  Variables: ${envNames.join(', ')} (values hidden)`] : []),
  ].join('\n');

async function confirm(question: string): Promise<void> {
  if (values.yes) {
    return;
  }
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await lines.question(`${question} [y/N] `).finally(() => lines.close());
  if (!/^y(es)?$/i.test(answer.trim())) {
    throw new Error('Nothing was changed.');
  }
}

function mcpName(): string {
  const [, name] = positionals;
  if (!mcpNameSchema.safeParse(name).success || positionals.length !== 2) {
    throw new Error(`Give the name of one MCP, such as: sudo ${PROGRAM} ${positionals[0]} terminal`);
  }
  return name!;
}

function toPort(text: string): number {
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`"${text}" is not a port. Use a number from 1 to 65535.`);
  }
  return port;
}

async function approve(): Promise<void> {
  const mcp = mcpName();
  const requested = Object.entries(await new RequestStore(paths.requests).all()).find(([name]) => name === mcp)?.[1];
  const current = (await approvals.all())[mcp];
  const program = requested ?? current;
  if (!program) {
    throw new Error(
      `There is no request for "${mcp}". Add it to mcp.json with "runtime": "host", and check that the Relay is paired.`,
    );
  }
  const userName = values['as-user'] ?? null;
  if (userName !== null && values.allow.length + values['allow-port'].length > 0) {
    throw new Error('Use --as-user without --allow and --allow-port. A normal user already has this access.');
  }
  const separateUser = await findUser(SEPARATE_USER);
  const user = userName === null ? separateUser : await findUser(userName);
  if (!separateUser || !user || user.uid === 0) {
    throw new Error(`The user "${userName ?? SEPARATE_USER}" does not exist or is not allowed.`);
  }
  const folders = [...new Set(await Promise.all(values.allow.map((folder) => checkFolder(folder))))];
  const ports = [...new Set(values['allow-port'].map(toPort))];
  console.error(`"${mcp}" wants to run this program on this machine:\n\n${describe(program)}\n`);
  if (userName !== null) {
    console.error(
      `WARNING: It runs as "${userName}" and can do everything that this user can: read all files, including keys and
passwords, and control Docker. If the Hub also runs on this machine, it can give itself access there.
It can also change your shell files, for example to steal your password at the next "sudo".\n`,
    );
  } else {
    console.error(
      `It runs as the separate user "${SEPARATE_USER}", and cannot connect to ${ports.length > 0 ? 'other ' : ''}programs on this machine.\n`,
    );
  }
  if (folders.length > 0) {
    console.error(
      `WARNING: It can read and change everything in:\n${folders.map((folder) => `  ${folder}`).join('\n')}
It can also open other files in the same home folder that are readable for everyone, if it knows their path.
Other MCPs that run as "${SEPARATE_USER}" get the same access.\n`,
    );
  }
  if (ports.length > 0) {
    console.error(
      `WARNING: It can connect to these ports on this machine: ${ports.join(', ')}
If the program there needs no login, it can do everything that this program can.
Other MCPs that run as "${SEPARATE_USER}" get the same access.\n`,
    );
  }
  await confirm('Approve it?');
  for (const folder of folders) {
    await shareFolder(folder, separateUser);
  }
  const { command, args, envNames, fingerprint } = program;
  const approval: Approval = {
    command,
    args,
    envNames,
    fingerprint,
    user: userName,
    folders,
    ports,
    approvedAt: new Date().toISOString(),
  };
  await approvals.set(mcp, approval);
  await removeUnusedRights(current?.folders ?? []);
  show({ mcp, ...approval }, `Approved "${mcp}". It starts in a few seconds.`);
}

async function revoke(): Promise<void> {
  const mcp = mcpName();
  const current = (await approvals.all())[mcp];
  if (!current) {
    return show({ mcp, removed: false }, `There is no approval for "${mcp}".`);
  }
  await approvals.delete(mcp);
  await removeUnusedRights(current.folders);
  show({ mcp, removed: true }, `Removed the approval of "${mcp}". It stops in a few seconds.`);
}

async function removeUnusedRights(folders: string[]): Promise<void> {
  const user = await findUser(SEPARATE_USER);
  const stillShared = Object.values(await approvals.all()).flatMap((approval) => approval.folders);
  for (const folder of folders.filter((path) => !stillShared.includes(path))) {
    if (user) {
      await unshareFolder(folder, user, stillShared);
    }
  }
}

async function list(): Promise<void> {
  const approved = await approvals.all();
  const waiting = Object.entries(await new RequestStore(paths.requests).all()).filter(
    ([mcp, { fingerprint }]) => approved[mcp]?.fingerprint !== fingerprint,
  );
  const text = [
    ...Object.entries(approved).map(
      ([mcp, approval]) =>
        `${mcp}: approved, runs as ${approval.user ?? SEPARATE_USER}\n${describe(approval)}${approval.folders.map((folder) => `\n  Folder:    ${folder}`).join('')}${approval.ports.map((port) => `\n  Port:      ${port}`).join('')}`,
    ),
    ...waiting.map(([mcp, program]) => `${mcp}: waits for an approval\n${describe(program)}`),
  ].join('\n\n');
  show({ approved, waiting: Object.fromEntries(waiting) }, text || 'There are no approvals, and no MCP waits for one.');
}

async function service(): Promise<void> {
  await mkdir(paths.logs, { recursive: true, mode: 0o700 });
  const logger = createLogger({ service: 'host-runner', dir: paths.logs, level: process.env.LOG_LEVEL });
  const runner = new RunnerService({ paths, logger });
  const stopCleanup = startLogCleanup({
    dir: paths.logs,
    retention: async () => ({ app: 7, audit: 7, 'audit-inputs': 7 }),
    logger,
  });
  closeOnStop(logger, async () => {
    stopCleanup();
    await runner.close();
  });
  await runner.start();
  logger.info({ event: 'runner_started' }, 'The host runner started');
}

const commands: Record<string, () => Promise<void>> = {
  install: async () => {
    await install(paths, import.meta.filename, (step) => console.error(`${step} ...`));
    const paired = (await readPairing(paths.pairing)) !== null;
    show({ installed: true, paired }, `Installed.${paired ? '' : ` Next step: sudo ${PROGRAM} pair`}`);
  },
  uninstall: async () => {
    await confirm('Remove the host runner, all approvals and the data of its MCPs?');
    await uninstall(paths);
    show({ installed: false }, 'Removed.');
  },
  pair: async () => {
    const { runnerId } = await pairWithRelay(
      paths.pairing,
      Number(values.port),
      await readSecret('Pairing token (hidden): '),
    );
    show({ runnerId }, 'Paired with the Relay. It connects in a few seconds.');
  },
  status: async () => {
    const [running, pairing] = [await isRunning(), await readPairing(paths.pairing)];
    show(
      { running, paired: pairing !== null, runnerId: pairing?.runnerId ?? null },
      `Service: ${running ? 'running' : 'stopped'}\nRelay:   ${pairing ? `paired on port ${pairing.port}` : 'not paired'}`,
    );
  },
  approve,
  revoke,
  approvals: list,
  service,
};

async function run(): Promise<void> {
  const [name = ''] = positionals;
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command || values.help) {
    console.log(HELP);
    process.exitCode = values.help ? 0 : 1;
    return;
  }
  if (process.getuid?.() !== 0) {
    throw new Error('This command needs admin rights. Run it with sudo.');
  }
  // The owner's user can change every other copy, so only the installation may run from there.
  if (name !== 'install' && import.meta.filename !== paths.code) {
    throw new Error(`Use the protected copy: sudo ${PROGRAM} ${name}`);
  }
  await command();
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
