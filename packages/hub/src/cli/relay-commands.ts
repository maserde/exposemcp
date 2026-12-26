import { HubIdentityStore } from '../identity/hub-identity-store.ts';
import { recordOfflineChange } from '../setup/set-up-hub.ts';
import { setupAuditEvents } from '../setup/setup-constants.ts';
import { cliErrors } from './cli-errors.ts';
import { type Command, type CommandInput, findOne, required, table } from './command.ts';

interface Relay {
  id: string;
  name: string;
  status: string;
  pairedAt: string | null;
}

const listRelays = ({ api }: CommandInput) => api.list<Relay>('/api/v1/relays');
const findRelay = async (input: CommandInput) => findOne(await listRelays(input), 'Relay', input.args[0]);

async function createToken({ api }: CommandInput, { id, name }: Relay) {
  const data = await api.call<{ token: string; expiresAt: string }>('POST', `/api/v1/relays/${id}/pairing-tokens`);
  return { data, text: `Pairing token for "${name}", valid once until ${data.expiresAt}:\n${data.token}` };
}

export const relayCommands: Record<string, Command> = {
  'relays list': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show all Relays',
    run: async (input) => {
      const data = await listRelays(input);
      const rows = data.map(({ id, name, status, pairedAt }) => [name, status, pairedAt ? 'paired' : 'not paired', id]);
      return { data, text: table(rows, 'There are no Relays yet.') };
    },
  },
  'relays create': {
    input: { maxArgs: 1, options: [] },
    usage: '<name>',
    help: 'Add a Relay and show its one-time pairing token',
    run: async (input) => {
      const name = required(input.args[0], 'the name of the Relay');
      return createToken(input, await input.api.call<Relay>('POST', '/api/v1/relays', { name }));
    },
  },
  'relays pair': {
    input: { maxArgs: 1, options: [] },
    usage: '<name>',
    help: 'Show a new pairing token for an existing Relay, for example after a lost key',
    run: async (input) => createToken(input, await findRelay(input)),
  },
  'relays remove': {
    input: { maxArgs: 1, options: [] },
    usage: '<name>',
    help: 'Unpair and remove a Relay, with its MCPs and all access to them',
    run: async (input) => {
      const data = await findRelay(input);
      await input.api.call('DELETE', `/api/v1/relays/${data.id}`);
      return { data, text: `Removed the Relay "${data.name}".` };
    },
  },
  'identity rotate': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Change the key pair of the Hub. Paired Relays accept it',
    run: async ({ api }) => {
      await api.call('POST', '/api/v1/hub-key-changes');
      return {
        data: { status: 'changed' },
        text: 'Changed the key of the Hub. The Relays connect again by themselves.',
      };
    },
  },
  'identity create': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Create a new key pair after the old one was lost. Every Relay must be paired again',
    run: async ({ paths }) => {
      if (await HubIdentityStore.load(paths.identity)) {
        throw cliErrors.hubIdentityAlreadyExists();
      }
      await HubIdentityStore.create(paths.identity);
      await recordOfflineChange(paths, setupAuditEvents.hubIdentityCreated, {});
      return {
        data: { status: 'created' },
        text: 'Created a new key. Restart the Hub, and then pair every Relay again with "hub relays pair <name>".',
      };
    },
  },
};
