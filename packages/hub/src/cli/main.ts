#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { findLogsByRequestId, type LogEntry } from '@mcp-platform/shared';
import { HubIdentityStore } from '../identity/hub-identity-store.ts';
import { DATA_DIR, hubPaths } from '../paths.ts';
import { callOwnerApi } from './owner-api.ts';

const HELP = `Usage: hub <command>

  hub relays list                 Show all Relays
  hub relays create <name>        Add a Relay and show its one-time pairing token
  hub relays pair <name>          Show a new pairing token for an existing Relay, for example after a lost key
  hub relays remove <name>        Unpair and remove a Relay
  hub mcps list                   Show the MCPs of all connected Relays
  hub identity rotate             Change the key pair of the Hub. Paired Relays accept it
  hub identity create             Create a new key pair after the old one was lost. Every Relay must be paired again
  hub logs --request <id>         Show all log lines of one request

Add --json to get the result as JSON.`;

interface Relay {
  id: string;
  name: string;
  status: string;
  pairedAt: string | null;
}

interface Mcp {
  name: string;
  status: string;
  tools: string[];
}

const paths = hubPaths(DATA_DIR);
const api = <T>(method: string, path: string, body?: object) => callOwnerApi<T>(paths.ownerSocket, method, path, body);

async function run(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, request: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [subject, action, name] = positionals;
  const show = (data: object | object[], text: () => string) =>
    console.log(values.json ? JSON.stringify(data, null, 2) : text());

  switch (`${subject ?? ''} ${action ?? ''}`.trim()) {
    case 'relays list': {
      const relays = await listRelays();
      return show(
        relays,
        () =>
          relays
            .map((relay) => `${relay.name}\t${relay.status}\t${relay.pairedAt ? 'paired' : 'not paired'}\t${relay.id}`)
            .join('\n') || 'There are no Relays yet.',
      );
    }
    case 'relays create': {
      const relay = await api<Relay>('POST', '/api/v1/relays', { name });
      return showToken(relay);
    }
    case 'relays pair':
      return showToken(await findRelay(name));
    case 'relays remove': {
      const relay = await findRelay(name);
      await api('DELETE', `/api/v1/relays/${relay.id}`);
      return show(relay, () => `Removed the Relay "${relay.name}".`);
    }
    case 'mcps list': {
      const { items } = await api<{ items: Mcp[] }>('GET', '/api/v1/mcps');
      return show(
        items,
        () =>
          items.map((mcp) => `${mcp.name}\t${mcp.status}\t${mcp.tools.length} tools`).join('\n') ||
          'No connected Relay has MCPs.',
      );
    }
    case 'identity rotate':
      await api('POST', '/api/v1/hub-key-changes');
      return show({ status: 'changed' }, () => 'Changed the key of the Hub. The Relays connect again by themselves.');
    case 'identity create':
      if (await HubIdentityStore.load(paths.identity)) {
        throw new Error('The Hub still has its key. Use "hub identity rotate" to change it.');
      }
      await HubIdentityStore.create(paths.identity);
      return show(
        { status: 'created' },
        () => 'Created a new key. Restart the Hub, and then pair every Relay again with "hub relays pair <name>".',
      );
    case 'logs': {
      if (!values.request) {
        throw new Error('Add the ID of the request: hub logs --request <id>');
      }
      const entries = await findLogsByRequestId(paths.logs, values.request);
      return show(entries, () => entries.map(formatLogEntry).join('\n') || 'There are no log lines for this request.');
    }
    default:
      console.log(HELP);
      if (subject && !values.help) {
        process.exitCode = 1;
      }
  }

  async function showToken({ id, name }: Relay): Promise<void> {
    const pairing = await api<{ token: string; expiresAt: string }>('POST', `/api/v1/relays/${id}/pairing-tokens`);
    show(pairing, () => `Pairing token for "${name}", valid once until ${pairing.expiresAt}:\n${pairing.token}`);
  }
}

/** Shows the most important fields first, and then every other field of the log line. */
function formatLogEntry({ time, level, service, event, message, requestId: _requestId, ...details }: LogEntry): string {
  return [
    time,
    level,
    service,
    event,
    message,
    ...Object.entries(details).map(
      ([name, value]) => `${name}=${typeof value === 'object' ? JSON.stringify(value) : value}`,
    ),
  ].join('  ');
}

async function listRelays(): Promise<Relay[]> {
  return (await api<{ items: Relay[] }>('GET', '/api/v1/relays')).items;
}

async function findRelay(name: string | undefined): Promise<Relay> {
  const relay = (await listRelays()).find((item) => item.name === name);
  if (!relay) {
    throw new Error(name ? `There is no Relay named "${name}".` : 'Add the name of the Relay.');
  }
  return relay;
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
