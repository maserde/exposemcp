#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { findLogsByRequestId } from '@mcp-platform/shared';
import { pairWithHub, readPairing, rotateRelayKey } from '../pairing/pairing.ts';
import { DATA_DIR, relayPaths } from '../paths.ts';
import { readSecret } from './read-secret.ts';

const HELP = `Usage: relay <command>

  relay pair <hub address>     Pair with a Hub, or replace a lost key. It asks for the token from "hub relays create" or "hub relays pair"
  relay status                 Show the Hub that this Relay is paired with
  relay identity rotate        Change the key pair of this Relay. No new pairing is needed
  relay logs --request <id>    Show all log lines of one request

Add --json to get the result as JSON.`;

const paths = relayPaths(DATA_DIR);

async function run(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, request: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, argument] = positionals;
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
