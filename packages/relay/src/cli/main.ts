#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { appendLogLine, findLogsByRequestId, readSecret } from '@mcp-platform/shared';
import { approveAddress, parseAddress, readApprovals, revokeAddress } from '../approvals/address-approvals.ts';
import { issueRunnerToken, readRunnerFile, unpairRunner } from '../host-runner/pairing-store.ts';
import { pairWithHub, readPairing, rotateRelayKey } from '../pairing/pairing.ts';
import { DATA_DIR, relayPaths } from '../paths.ts';

const HELP = `Usage: relay <command>

  relay pair <hub address>     Pair with a Hub, or replace a lost key. It asks for the token from "hub relays create" or "hub relays pair"
  relay status                 Show the Hub that this Relay is paired with
  relay identity rotate        Change the key pair of this Relay. No new pairing is needed
  relay logs --request <id>    Show all log lines of one request
  relay approve <mcp> <host:port>  Approve one private address for an MCP
  relay revoke <mcp> <host:port>   Remove one private address approval
  relay approvals                  List private address approvals
  relay runner pair                Create a host runner pairing token
  relay runner status              Show the host runner pairing status
  relay runner unpair              Remove the host runner pairing

Add --json to get the result as JSON.`;

const paths = relayPaths(DATA_DIR);
type ApprovalCommand = 'approve' | 'revoke' | 'approvals';

/** Record local CLI actions without mixing log lines into command output. */
async function runApprovalCommand(command: ApprovalCommand, args: string[], json: boolean): Promise<void> {
  const requestId = randomUUID();
  const startedAt = Date.now();
  try {
    await mkdir(paths.logs, { recursive: true, mode: 0o700 });
  } catch (error) {
    console.error(
      'Could not create the Relay log directory:',
      error instanceof Error ? error.message : 'unknown error',
    );
  }
  const log = (event: string, error?: unknown) => {
    const time = new Date().toISOString();
    try {
      appendLogLine(
        paths.logs,
        'app',
        time,
        JSON.stringify({
          time,
          service: 'relay',
          level: error === undefined ? 'info' : 'error',
          event,
          requestId,
          command,
          actor: 'local CLI',
          durationMs: Date.now() - startedAt,
          message: error instanceof Error ? error.message : `Relay ${command}: ${event}.`,
        }),
      );
    } catch (cause) {
      const code = cause instanceof Error && 'code' in cause ? cause.code : 'unknown';
      console.error(`Could not write the Relay CLI log (${code}).`);
    }
  };
  log('approval_cli_started');
  try {
    await showApprovalResult(command, args, json);
  } catch (error) {
    log('approval_cli_failed', error);
    throw error;
  }
  log('approval_cli_completed');
}

/** Validate the arguments, run the approval action and render its result. */
async function showApprovalResult(command: ApprovalCommand, args: string[], json: boolean): Promise<void> {
  if (command === 'approvals') {
    if (args.length !== 0) {
      throw new Error('Usage: relay approvals [--json]');
    }
    const { addresses } = await readApprovals(paths.approvals);
    const rows = Object.entries(addresses).flatMap(([mcp, list]) =>
      list.map(({ host, port }) => ({ mcp, address: `${host}:${port}` })),
    );
    if (json) {
      console.log(JSON.stringify(rows, null, 2));
    } else if (rows.length > 0) {
      console.table(rows);
    } else {
      console.log('There are no private address approvals.');
    }
    return;
  }
  const [mcp, text] = args;
  if (args.length !== 2 || !mcp || !text) {
    throw new Error(`Usage: relay ${command} <mcp> <host:port> [--json]`);
  }
  const address = parseAddress(text);
  const destination = `${address.host}:${address.port}`;
  const show = (data: object, message: string) => console.log(json ? JSON.stringify(data, null, 2) : message);
  if (command === 'approve') {
    await approveAddress(paths.approvals, mcp, address);
    show(
      { mcp, address: destination, approved: true },
      `Approved. "${mcp}" can now reach ${destination}. It restarts in a few seconds.`,
    );
    return;
  }
  const removed = await revokeAddress(paths.approvals, mcp, address);
  const message = removed
    ? `Revoked. "${mcp}" can no longer reach ${destination}. It restarts in a few seconds.`
    : `No approval for "${mcp}" at ${destination}.`;
  show({ mcp, address: destination, removed }, message);
}

/** Runs a local runner command without writing credentials to the logs. */
async function runRunnerCommand(args: string[], json: boolean): Promise<void> {
  const [command] = args;
  if (args.length !== 1 || (command !== 'pair' && command !== 'status' && command !== 'unpair')) {
    throw new Error('Usage: relay runner <pair|status|unpair> [--json]');
  }
  const show = (data: object, message: string) => console.log(json ? JSON.stringify(data, null, 2) : message);
  if (command === 'pair') {
    const { token, expiresAt } = await issueRunnerToken(paths.runner);
    const nextStep = 'Run on the host: sudo relay-host pair';
    show({ token, expiresAt, nextStep }, `${token}\nExpires at ${expiresAt}.\n${nextStep}`);
    return;
  }
  if (command === 'unpair') {
    await unpairRunner(paths.runner);
    show({ status: 'not_paired' }, 'Host runner unpaired. The connection closes in a few seconds.');
    return;
  }
  const runner = (await readRunnerFile(paths.runner))?.runner;
  if (!runner) {
    show({ status: 'not_paired' }, 'No host runner is paired.');
    return;
  }
  show(
    { status: 'paired', runnerId: runner.id, pairedAt: runner.pairedAt },
    `Host runner ${runner.id} paired at ${runner.pairedAt}.`,
  );
}

/** Dispatch one Relay CLI command. */
async function run(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, request: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, argument] = positionals;
  if (command === 'runner') {
    if (values.help) {
      console.log(HELP);
      return;
    }
    if (values.request !== undefined) {
      throw new Error('--request is only supported by relay logs.');
    }
    await runRunnerCommand(positionals.slice(1), values.json ?? false);
    return;
  }
  if (command === 'approve' || command === 'revoke' || command === 'approvals') {
    if (values.help) {
      console.log(HELP);
      return;
    }
    if (values.request !== undefined) {
      throw new Error('--request is only supported by relay logs.');
    }
    await runApprovalCommand(command, positionals.slice(1), values.json ?? false);
    return;
  }
  const show = (data: object, text: string) => console.log(values.json ? JSON.stringify(data, null, 2) : text);
  if (command === 'pair' && argument) {
    const { relayId, hubUrl } = await pairWithHub(
      paths.pairing,
      argument,
      await readSecret('Pairing token (hidden): '),
    );
    return show({ relayId, hubUrl }, `Paired with ${hubUrl} as ${relayId}. The Relay connects in a few seconds.`);
  }
  if (command === 'status') {
    const pairing = await readPairing(paths.pairing);
    if (!pairing) {
      return show({ status: 'not_paired' }, 'This Relay is not paired.');
    }
    const { relayId, hubUrl } = pairing;
    return show({ status: 'paired', relayId, hubUrl }, `Paired with ${hubUrl} as ${relayId}.`);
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
  if (command && !values.help) {
    process.exitCode = 1;
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
