import { computed, reactive } from 'vue';
import type {
  Address,
  ApiKey,
  Client,
  Config,
  Grant,
  GroupLink,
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

let counter = 0;
/** Creates a unique sample ID. */
export const uid = (prefix: string): string =>
  `${prefix}_${(++counter).toString(36).padStart(4, '0')}${Math.random().toString(36).slice(2, 8)}`;

/** Everything that the pages show. The prototype fills it with sample data, and the console with data of the Hub. */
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

/** Exposes or hides an MCP, together with its public addresses. */
export function setExposed(m: Mcp, exposed: boolean): void {
  m.exposed = exposed;
  db.addresses = db.addresses.filter((a) => a.mcpId !== m.id);
  if (exposed) {
    db.addresses.push(
      { type: 'dns_record', name: m.hostname!, status: 'ok', error: null, mcpId: m.id },
      { type: 'oauth_resource', name: urlOf(m), status: 'ok', error: null, mcpId: m.id },
    );
  }
}

/** Returns the access without one MCP. */
const withoutMcp = (grants: Grant[], id: string): Grant[] => grants.filter((g) => g.mcpId !== id);
/** Forgets an MCP and all access to it. */
export function forgetMcp(id: string): void {
  for (const holder of [...db.clients, ...db.keys, ...db.users, ...db.groups]) {
    holder.access = withoutMcp(holder.access, id);
  }
  for (const group of db.groups) {
    group.prefixes = group.prefixes.filter((p) => p.mcpId !== id);
  }
  db.tools = db.tools.filter((t) => t.mcpId !== id);
  db.addresses = db.addresses.filter((a) => a.mcpId !== id);
  db.mcps = db.mcps.filter((m) => m.id !== id);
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

/** Saves a group link together with its DNS record. */
export function setLink(g: McpToolGroup, link: GroupLink): void {
  g.link = link;
  db.addresses = db.addresses.filter((a) => a.mcpToolGroupId !== g.id);
  if (link.enabled) {
    db.addresses.push({
      type: 'dns_record',
      name: link.hostname!,
      status: 'ok',
      error: null,
      mcpToolGroupId: g.id,
    });
  }
}

/** Deletes an MCP tool group with its link and takes it from its holders. */
export function removeGroup(id: string): void {
  for (const holder of [...db.users, ...db.keys, ...db.clients]) {
    holder.mcpToolGroupIds = holder.mcpToolGroupIds.filter((g) => g !== id);
  }
  db.addresses = db.addresses.filter((a) => a.mcpToolGroupId !== id);
  db.groups = db.groups.filter((g) => g.id !== id);
}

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
