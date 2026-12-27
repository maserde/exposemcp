import { HubIdentityStore } from '@exposemcp/hub/identity/hub-identity-store.ts';
import type { RelayResponse } from '@exposemcp/hub/modules/relays/relay-schemas.ts';
import type { RelayPairingToken } from '@exposemcp/hub/modules/relays/relay-service.ts';
import { recordOfflineChange } from '@exposemcp/hub/setup/set-up-hub.ts';
import { setupAuditEvents } from '@exposemcp/hub/setup/setup-constants.ts';
import { cliErrors } from './cli-errors.ts';
import type { CommandStatus } from './command.ts';
import { type Command, type CommandInput, type CommandResult, findOne, required, table } from './command.ts';

type Relay = RelayResponse;

/** Fetches all Relays through the paginated owner API. */
const listRelays = ({ api }: CommandInput): Promise<Relay[]> => api.list<Relay>('/api/v1/relays');
/** Resolves the first CLI argument as a Relay name or ID. */
const findRelay = async (input: CommandInput): Promise<Relay> =>
  findOne(await listRelays(input), 'Relay', input.args[0]);

/** Issues and displays a single-use pairing token for the selected Relay. */
async function createToken({ api }: CommandInput, { id, name }: Relay): Promise<CommandResult<RelayPairingToken>> {
  const data = await api.call<RelayPairingToken>('POST', `/api/v1/relays/${id}/pairing-tokens`);
  return { data, text: `Pairing token for "${name}", valid once until ${data.expiresAt}:\n${data.token}` };
}

export const relayCommands: Record<string, Command> = {
  'relays list': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Show all Relays',
    run: async (input: CommandInput): Promise<CommandResult<Relay[]>> => {
      const data = await listRelays(input);
      const rows = data.map(({ id, name, status, managementLevel, pairedAt }) => [
        name,
        status,
        pairedAt ? 'paired' : 'not paired',
        `management: ${managementLevel ?? 'unknown'}`,
        id,
      ]);
      return { data, text: table(rows, 'There are no Relays yet.') };
    },
  },
  'relays create': {
    input: { maxArgs: 1, options: [] },
    usage: '<name>',
    help: 'Add a Relay and show its one-time pairing token',
    run: async (input: CommandInput): Promise<CommandResult<RelayPairingToken>> => {
      const name = required(input.args[0], 'the name of the Relay');
      return createToken(input, await input.api.call<Relay>('POST', '/api/v1/relays', { name }));
    },
  },
  'relays pair': {
    input: { maxArgs: 1, options: [] },
    usage: '<name>',
    help: 'Show a new pairing token for an existing Relay, for example after a lost key',
    run: async (input: CommandInput): Promise<CommandResult<RelayPairingToken>> =>
      createToken(input, await findRelay(input)),
  },
  'relays remove': {
    input: { maxArgs: 1, options: [] },
    usage: '<name>',
    help: 'Unpair and remove a Relay, with its MCPs and all access to them',
    run: async (input: CommandInput): Promise<CommandResult<Relay>> => {
      const data = await findRelay(input);
      await input.api.call('DELETE', `/api/v1/relays/${data.id}`);
      return { data, text: `Removed the Relay "${data.name}".` };
    },
  },
  'identity rotate': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Change the key pair of the Hub. Paired Relays accept it',
    run: async ({ api }: CommandInput): Promise<CommandResult<CommandStatus>> => {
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
    run: async ({ paths }: CommandInput): Promise<CommandResult<CommandStatus>> => {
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
