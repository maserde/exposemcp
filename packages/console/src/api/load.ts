import type { Client as HubClient } from '@exposemcp/console/api/generated/client/index.ts';
import * as api from '@exposemcp/console/api/generated/sdk.gen.ts';
import type {
  GetApiV1ActivityResponses,
  GetApiV1ApiKeysResponses,
  GetApiV1ClientsResponses,
  GetApiV1McpsByMcpIdConfigurationResponses,
  GetApiV1McpsResponses,
  GetApiV1RelaysResponses,
  Problem,
} from '@exposemcp/console/api/generated/types.gen.ts';
import type { CallFilter, CallPage } from '@exposemcp/console/data/source.ts';
import { can, db, hub } from '@exposemcp/console/data/store.ts';
import type { Activity, ApiKey, Client, Config, Mcp, OwnAccess, Relay } from '@exposemcp/console/data/types.ts';

/** The largest page that the Hub returns. */
const PAGE_ROWS = 100;
const UNAUTHORIZED = 401;
const NO_ANSWER = 'The Hub did not answer. Check your connection and try again.';

/** An answer of the Hub that is not a success. Without a status, the Hub did not answer. */
export class HubError extends Error {
  readonly status: number | undefined;
  /** What kind of problem it is, such as `fresh_login_needed`. */
  readonly code: string | undefined;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }

  /** Tells if the session ended. */
  get isSignedOut(): boolean {
    return this.status === UNAUTHORIZED;
  }
}

interface Answer<Data> {
  data?: Data;
  error?: unknown;
  response?: Response;
}
interface ListPage<Item> {
  items: Item[];
  nextCursor: string | null;
}

/** Returns the text of a problem. */
export const textOf = (problem: unknown): string => (problem instanceof Error ? problem.message : String(problem));

/** Returns the data of an answer, or throws the problem that the Hub describes. */
export async function dataOf<Data>(request: Promise<Answer<Data>>): Promise<Data> {
  const { data, error, response } = await request;
  if (data === undefined) {
    const { detail, errors = [], code } = (error ?? {}) as Partial<Problem>;
    const fields = errors.map(({ field, message }) => (field ? `${field}: ${message}` : message));
    throw new HubError([detail || NO_ANSWER, ...fields].join(' '), response?.status, code);
  }

  return data;
}

/** Reads all pages of a list. */
export async function readAll<Item>(
  read: (query: { limit: number; cursor?: string }) => Promise<Answer<ListPage<Item>>>,
): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | null = null;
  do {
    const page: ListPage<Item> = await dataOf(read({ limit: PAGE_ROWS, ...(cursor && { cursor }) }));
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);

  return items;
}

/** Turns a time of the API into a number. */
const time = (text: string): number => Date.parse(text);
/** Turns an optional time of the API into a number. */
const timeOrNull = (text: string | null): number | null => (text === null ? null : time(text));

/** Prepares a Relay for the pages. */
const toRelay = (relay: GetApiV1RelaysResponses[200]['items'][number]): Relay => ({
  ...relay,
  pairedAt: timeOrNull(relay.pairedAt),
});
/** Prepares an MCP for the pages. Its configuration is on the Relay, and is read later. */
const toMcp = (mcp: GetApiV1McpsResponses[200]['items'][number]): Mcp => {
  const {
    config = null,
    hidden = false,
    revision = null,
    secretNames = [],
  } = db.mcps.find(({ id }) => id === mcp.id) ?? {};

  return { ...mcp, config, hidden, revision, secretNames, uninstalled: false };
};
/** Prepares an app for the pages. The Hub has no waiting apps any more (BE-103). */
const toClient = (client: GetApiV1ClientsResponses[200]['items'][number]): Client => ({
  ...client,
  status: client.status === 'active' ? 'active' : 'revoked',
  userEmail: client.userEmail ?? '',
  createdAt: time(client.createdAt),
  lastUsedAt: timeOrNull(client.lastUsedAt),
});
/** Prepares an API key for the pages. */
const toKey = (key: GetApiV1ApiKeysResponses[200]['items'][number]): ApiKey => ({
  ...key,
  status: key.status === 'active' ? 'active' : 'revoked',
  expiresAt: timeOrNull(key.expiresAt),
  lastUsedAt: timeOrNull(key.lastUsedAt),
});
/** Prepares a tool call for the pages. */
const toCall = (call: GetApiV1ActivityResponses[200]['items'][number]): Activity => ({
  ...call,
  time: time(call.time),
});

type Configuration = GetApiV1McpsByMcpIdConfigurationResponses[200];

/** Lists names with their values, or with empty values when the Relay hides them. */
const pairs = (names: string[], values: Record<string, string> = {}): { name: string; value: string }[] =>
  names.map((name) => ({ name, value: values[name] ?? '' }));

/** Prepares a configuration for the pages. Null means that the Relay does not know the kind. */
export function toConfig({ configuration, transport, headerNames, envNames }: Configuration): Config | null {
  if (configuration && 'command' in configuration) {
    const { command, args = [], env = {} } = configuration;
    return { kind: 'command', command, args, env: pairs(Object.keys(env), env) };
  }
  if (configuration) {
    const { url, type, headers = {} } = configuration;
    return { kind: 'url', url, type, headers: pairs(Object.keys(headers), headers) };
  }
  if (transport === null) {
    return null;
  }

  return transport === 'stdio'
    ? { kind: 'command', command: '', args: [], env: pairs(envNames) }
    : { kind: 'url', url: '', type: transport, headers: pairs(headerNames) };
}

export interface LoadResult {
  /** Which lists could not be read, and why. */
  problems: string[];
  signedOut: boolean;
}

interface ListReader {
  /** What the person must be allowed to do to read the list. */
  action: string;
  title: string;
  read: () => Promise<void>;
}

/** Describes how one list gets from the Hub to the pages. */
function listReader<Item>(
  [action, title]: [string, string],
  request: (query: { limit: number; cursor?: string }) => Promise<Answer<ListPage<Item>>>,
  save: (items: Item[]) => void,
): ListReader {
  return { action, title, read: async (): Promise<void> => save(await readAll(request)) };
}

/** Returns a reader for every list of the Hub. */
function listReaders(client: HubClient): ListReader[] {
  return [
    listReader(
      ['relays.read', 'Relays'],
      (query) => api.getApiV1Relays({ client, query }),
      (items) => {
        db.relays = items.map(toRelay);
      },
    ),
    listReader(
      ['mcps.read', 'MCPs'],
      (query) => api.getApiV1Mcps({ client, query }),
      (items) => {
        db.mcps = items.map(toMcp);
      },
    ),
    listReader(
      ['mcps.read', 'Tools'],
      (query) => api.getApiV1Tools({ client, query }),
      (items) => {
        db.tools = items;
      },
    ),
    listReader(
      ['clients.read', 'Apps'],
      (query) => api.getApiV1Clients({ client, query }),
      (items) => {
        db.clients = items.map(toClient);
      },
    ),
    listReader(
      ['api_keys.read', 'API keys'],
      (query) => api.getApiV1ApiKeys({ client, query }),
      (items) => {
        db.keys = items.map(toKey);
      },
    ),
    listReader(
      ['users.read', 'People'],
      (query) => api.getApiV1Users({ client, query }),
      (items) => {
        db.users = items.map((user) => ({ ...user, invitation: null }));
      },
    ),
    listReader(
      ['mcp_tool_groups.read', 'MCP tool groups'],
      (query) => api.getApiV1McpToolGroups({ client, query }),
      (items) => {
        db.groups = items;
      },
    ),
    listReader(
      ['integrations.read', 'Integrations'],
      (query) => api.getApiV1Integrations({ client, query }),
      (items) => {
        db.integrations = items;
      },
    ),
  ];
}

/** Reads the public addresses. The Hub asks Cloudflare and WorkOS each time, so no other list waits for them. */
export async function loadAddresses(client: HubClient): Promise<void> {
  if (!can('integrations.read') || hub.addressCheck === 'running') {
    return;
  }
  hub.addressCheck = 'running';
  try {
    db.addresses = await readAll((query) => api.getApiV1PublicAddresses({ client, query }));
    hub.addressCheck = 'done';
  } catch (problem) {
    hub.addressProblem = textOf(problem);
    hub.addressCheck = 'failed';
  }
}

/** Reads every list that this person may see. A list that fails keeps its last data. */
export async function loadLists(client: HubClient): Promise<LoadResult> {
  const allowed = listReaders(client).filter(({ action }) => can(action));
  const results = await Promise.allSettled(allowed.map(({ read }) => read()));
  hub.readAt = Date.now();

  const errors = results.flatMap((result, i) =>
    result.status === 'rejected' ? [{ title: allowed[i]!.title, reason: result.reason as unknown }] : [],
  );
  // A Hub that is offline fails for every list, and one line is enough for that.
  const byText = Map.groupBy(errors, ({ reason }) => textOf(reason));

  return {
    problems: [...byText].map(([text, list]) => `${list.map(({ title }) => title).join(', ')}: ${text}`),
    signedOut: errors.some(({ reason }) => reason instanceof HubError && reason.isSignedOut),
  };
}

/** Reads tool calls with a filter. */
export async function loadCalls(
  client: HubClient,
  { from, ...filter }: CallFilter,
  limit: number,
  cursor?: string,
): Promise<CallPage> {
  const query = { ...filter, limit, ...(cursor && { cursor }), ...(from && { from: new Date(from).toISOString() }) };
  const { items, nextCursor } = await dataOf(api.getApiV1Activity({ client, query }));

  return { items: items.map(toCall), nextCursor };
}

/** Reads the configuration of an MCP from its Relay. */
export async function loadConfiguration(client: HubClient, mcp: Mcp): Promise<void> {
  const configuration = await dataOf(api.getApiV1McpsByMcpIdConfiguration({ client, path: { mcpId: mcp.id } }));
  // The list can be read again meanwhile, so the MCP on the page can be a newer object.
  const current = db.mcps.find(({ id }) => id === mcp.id) ?? mcp;
  current.config = toConfig(configuration);
  current.hidden = configuration.hidden;
  current.revision = configuration.revision;
  current.secretNames = configuration.secretNames;
}

/** Reads what a listed person can use. */
export async function loadOwnAccess(client: HubClient): Promise<OwnAccess> {
  const [{ email }, mcps, clients] = await Promise.all([
    dataOf(api.getApiV1Me({ client })),
    readAll((query) => api.getApiV1MeMcps({ client, query })),
    readAll((query) => api.getApiV1MeClients({ client, query })),
  ]);

  return {
    email,
    mcps,
    clients: clients.map(({ id, name, status, lastUsedAt }) => ({
      id,
      name,
      status: status === 'active' ? 'active' : 'revoked',
      lastUsedAt: timeOrNull(lastUsedAt),
    })),
  };
}
