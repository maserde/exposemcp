import { computed, reactive } from 'vue';
import type {
  Address,
  ApiKey,
  Client,
  Config,
  Grant,
  Integration,
  Mcp,
  McpToolGroup,
  Relay,
  Tool,
  User,
} from './types.ts';

const EXPIRES_SOON_MS = 14 * 24 * 60 * 60 * 1000;

/** The Hub and the person who is signed in. */
export const hub = reactive({
  address: '',
  email: '',
  roleName: '',
  /** Null when this person may not know it. */
  ownerEmail: null as string | null,
  /** What the person may do. Null means everything. */
  actions: null as readonly string[] | null,
  /** The Hub asks Cloudflare and WorkOS about the public addresses, so this check can take longer. */
  addressCheck: 'waiting' as 'waiting' | 'running' | 'done' | 'failed',
  addressProblem: '',
  /** When the shown data was read. */
  readAt: Date.now(),
});
/** Tells if the person may do this in the Hub. */
export const can = (action: string): boolean => hub.actions === null || hub.actions.includes(action);
/** Tells if the person owns the Hub. */
export const isOwner = (): boolean => hub.actions === null;
/** Tells if the person can see access. It can come from groups, and needs the names of tools. */
export const seesAccess = (): boolean => can('mcps.read') && can('mcp_tool_groups.read');
/** Returns the time to which all other times are compared. */
export const now = (): number => hub.readAt;
/** Returns the domain for new public addresses, which is the one of the Hub. */
export const domain = (): string => hub.address.replace(/^https?:\/\/[^.]+\./, '').replace(/:\d+$/, '');

/** Everything that the pages show. `api/load.ts` fills it with data of the Hub. */
export const db = reactive({
  relays: [] as Relay[],
  mcps: [] as Mcp[],
  tools: [] as Tool[],
  clients: [] as Client[],
  keys: [] as ApiKey[],
  users: [] as User[],
  groups: [] as McpToolGroup[],
  addresses: [] as Address[],
  integrations: [] as Integration[],
});

/** Returns the public address of an MCP. */
export const urlOf = (m: Mcp): string => (m.hostname ? `https://${m.hostname}/mcp` : '');
/** Finds a Relay by ID. */
export const relayOf = (id: string): Relay | undefined => db.relays.find((r) => r.id === id);
/** Finds an MCP by ID. */
export const mcpOf = (id: string): Mcp | undefined => db.mcps.find((m) => m.id === id);
/** Returns all tools of an MCP. */
export const toolsOf = (mcpId: string): Tool[] => db.tools.filter((t) => t.mcpId === mcpId);
/** Tells if an active key expires soon. */
export const expiresSoon = (key: ApiKey): boolean =>
  key.status === 'active' && key.expiresAt !== null && key.expiresAt - now() < EXPIRES_SOON_MS;
/** Finds an MCP tool group by ID. */
export const groupOf = (id: string): McpToolGroup | undefined => db.groups.find((g) => g.id === id);

/* An address that somebody else manages, or that nobody needs, also works. */
const WORKING_ADDRESS: Address['status'][] = ['ok', 'external', 'not_needed'];
export const unreviewedTools = computed(() => db.tools.filter((t) => t.review !== 'reviewed'));
export const brokenAddresses = computed(() => db.addresses.filter((a) => !WORKING_ADDRESS.includes(a.status)));

/** Tells if an app belongs to the owner, so it has its own access. */
export const isOwnerApp = (c: Client): boolean =>
  hub.ownerEmail === null ? c.listedUserId === null : c.userEmail?.toLowerCase() === hub.ownerEmail.toLowerCase();

/** The access that counts for an app: its own for the owner, the one of the person for listed people, else none. */
export function clientTools(c: Client): EffectiveTool[] {
  if (isOwnerApp(c)) {
    return effectiveTools(c);
  }
  const user = db.users.find((u) => u.id === c.listedUserId);
  return user ? effectiveTools(user) : [];
}

export interface EffectiveTool {
  tool: Tool;
  sources: string[];
}
/** The sum of direct access and all groups. No rule takes a tool away. */
export function effectiveTools(holder: { access: Grant[]; mcpToolGroupIds: string[] }): EffectiveTool[] {
  const sources = new Map<string, string[]>();
  const add = (grants: Grant[], source: string): void => {
    for (const g of grants) {
      for (const id of g.toolIds) {
        sources.set(id, [...(sources.get(id) ?? []), source]);
      }
    }
  };
  add(holder.access, 'Direct');
  for (const id of holder.mcpToolGroupIds) {
    const group = groupOf(id);
    if (group) {
      add(group.access, group.name);
    }
  }
  return db.tools.filter((t) => sources.has(t.id)).map((tool) => ({ tool, sources: sources.get(tool.id)! }));
}

/** Who can call an MCP now, for its Access tab. */
export function holdersOf(
  mcpId: string,
): { key: string; kind: string; name: string; detail: string; tools: number; page: string }[] {
  const count = (list: EffectiveTool[]): number => list.filter((e) => e.tool.mcpId === mcpId).length;
  return [
    ...db.clients
      .filter((c) => c.status === 'active' && !c.listedUserId)
      .map((c) => ({
        key: c.id,
        kind: 'App',
        name: c.name,
        detail: c.userEmail,
        tools: count(clientTools(c)),
        page: 'apps',
      })),
    ...db.users.map((u) => ({
      key: u.id,
      kind: 'Person',
      name: u.name ?? u.email,
      detail: u.name ? u.email : 'Not signed in yet',
      tools: count(effectiveTools(u)),
      page: 'people',
    })),
    ...db.keys
      .filter((k) => k.status === 'active')
      .map((k) => ({
        key: k.id,
        kind: 'API key',
        name: k.name,
        detail: k.keyHint ?? '',
        tools: count(effectiveTools(k)),
        page: 'api-keys',
      })),
  ].filter((h) => h.tools > 0);
}

/** Returns the public address of a group link, or null before the link has one. */
export const linkUrlOf = (g: McpToolGroup): string | null => g.link.hostname && `https://${g.link.hostname}/mcp`;
/** Returns the prefix of an MCP in a group link. */
export const prefixOf = (g: McpToolGroup, mcpId: string): string =>
  g.prefixes.find((p) => p.mcpId === mcpId)?.prefix ?? mcpOf(mcpId)?.name ?? '';
/** Tells if another MCP or group link has this hostname, also while it is private or off. */
export const hostnameTaken = (hostname: string, ownId: string): boolean =>
  `https://${hostname}` === hub.address ||
  db.mcps.some((m) => m.id !== ownId && m.hostname === hostname) ||
  db.groups.some((g) => g.id !== ownId && g.link.hostname === hostname);

/** Identifies what a configuration starts or reaches. The Hub hides an MCP when this changes. */
export const configKey = (c: Config): string =>
  JSON.stringify(c.kind === 'url' ? [c.url, c.type] : [c.command, c.args, c.env]);
/** Returns the address to which the Relay binds secrets. A program has none. */
export const secretAddress = (c: Config): string | null => (c.kind === 'url' ? c.url : null);
/** Lists the names of all secrets that a configuration refers to. */
export const secretNames = (c: Config): string[] => {
  const text = c.kind === 'url' ? [c.url, ...c.headers.map((h) => h.value)] : [...c.args, ...c.env.map((e) => e.value)];
  return [...new Set(text.flatMap((t) => [...t.matchAll(/\$\{([A-Za-z_]\w*)}/g)].map((m) => m[1]!)))];
};
