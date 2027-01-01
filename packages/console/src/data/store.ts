import { computed, reactive } from 'vue';
import type {
  Activity,
  Address,
  ApiKey,
  Client,
  Config,
  Grant,
  GroupLink,
  Mcp,
  McpToolGroup,
  Relay,
  Result,
  Tool,
  User,
} from './types.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const EXPIRES_SOON_MS = 14 * DAY;
export const now = Date.now();
export const DOMAIN = 'rumahdata.example';
export const OWNER = 'dimas@rumahdata.example';

let counter = 0;
/** Creates a unique sample ID. */
export const uid = (prefix: string): string =>
  `${prefix}_${(++counter).toString(36).padStart(4, '0')}${Math.random().toString(36).slice(2, 8)}`;

const toolSeed: Record<string, [string, string, Tool['review']?][]> = {
  grafana: [
    ['search_dashboards', 'Find dashboards by title or tag'],
    ['get_dashboard', 'Read one dashboard with its panels'],
    ['query_prometheus', 'Run a PromQL query against a data source'],
    ['list_alert_rules', 'List alert rules and their current state', 'changed'],
    ['update_dashboard', 'Create or overwrite a dashboard', 'new'],
  ],
  'home-assistant': [
    ['get_states', 'Read the state of every device'],
    ['turn_on', 'Turn on a light, switch or scene'],
    ['turn_off', 'Turn off a light, switch or scene'],
    ['set_temperature', 'Set the target temperature of a thermostat'],
  ],
  postgres: [
    ['list_tables', 'List tables and columns in a schema'],
    ['query', 'Run a read-only SQL query'],
    ['explain_query', 'Show the plan of a SQL query'],
  ],
  time: [
    ['get_current_time', 'Current time in a timezone'],
    ['convert_time', 'Convert a time between timezones'],
  ],
  terminal: [
    ['run_command', 'Run a shell command as the Relay user'],
    ['read_file', 'Read a file from disk'],
  ],
  paperless: [
    ['search_documents', 'Search scanned documents by text'],
    ['get_document', 'Read one document with its tags'],
    ['add_tag', 'Add a tag to a document', 'new'],
  ],
};

/** Builds a sample MCP. */
const mcp = (name: string, relayId: string, exposed: boolean, config: Config, extra: Partial<Mcp> = {}): Mcp => ({
  id: `mcp_${name}`,
  name,
  relayId,
  exposed,
  config,
  hostname: `mcp-${name}`,
  logInputs: false,
  status: 'online',
  hidden: false,
  uninstalled: false,
  ...extra,
});

/** Builds sample access, by default to all reviewed and changed tools. */
const grant = (name: string, tools?: string[], includeFutureTools = false): Grant => ({
  mcpId: `mcp_${name}`,
  includeFutureTools,
  toolIds: (tools ?? (toolSeed[name] ?? []).filter((t) => t[2] !== 'new').map((t) => t[0])).map(
    (t) => `tol_${name}_${t}`,
  ),
});

/** Builds a sample client. */
const client = (c: Pick<Client, 'id' | 'name' | 'userEmail' | 'redirectUris'> & Partial<Client>): Client => ({
  status: 'active',
  listedUserId: null,
  clientId: `client_01J${c.id.slice(4).toUpperCase()}`,
  access: [],
  mcpToolGroupIds: [],
  createdAt: now - 9 * DAY,
  lastUsedAt: null,
  ...c,
});

export const db = reactive({
  relays: [
    { id: 'rel_home', name: 'home-server', status: 'online', managementLevel: 'url', pairedAt: now - 41 * DAY },
    { id: 'rel_laptop', name: 'dimas-laptop', status: 'online', managementLevel: 'off', pairedAt: now - 12 * DAY },
    { id: 'rel_nas', name: 'nas', status: 'offline', managementLevel: 'all', pairedAt: now - 38 * DAY },
  ] as Relay[],
  mcps: [
    mcp('grafana', 'rel_home', true, {
      kind: 'url',
      url: 'http://127.0.0.1:3000/mcp',
      type: 'http',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the Relay replaces this placeholder, not JavaScript.
      headers: [{ name: 'Authorization', value: 'Bearer ${GRAFANA_TOKEN}' }],
    }),
    mcp(
      'home-assistant',
      'rel_home',
      true,
      {
        kind: 'url',
        url: 'http://192.168.1.20:8123/mcp_server/sse',
        type: 'sse',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the Relay replaces this placeholder, not JavaScript.
        headers: [{ name: 'Authorization', value: 'Bearer ${HASS_TOKEN}' }],
      },
      { logInputs: true },
    ),
    mcp('postgres', 'rel_home', false, { kind: 'url', url: 'http://127.0.0.1:8811/mcp', type: 'http', headers: [] }),
    mcp(
      'time',
      'rel_laptop',
      true,
      { kind: 'command', command: 'uvx', args: ['mcp-server-time==2025.8.4'], env: [] },
      { hidden: true },
    ),
    mcp(
      'terminal',
      'rel_laptop',
      false,
      { kind: 'command', command: 'npx', args: [], env: [{ name: 'SHELL', value: '' }] },
      { hidden: true },
    ),
    mcp(
      'paperless',
      'rel_nas',
      true,
      {
        kind: 'command',
        command: 'uvx',
        args: ['paperless-mcp==1.4.0'],
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the Relay replaces this placeholder, not JavaScript.
        env: [{ name: 'PAPERLESS_TOKEN', value: '${PAPERLESS_TOKEN}' }],
      },
      { status: 'offline' },
    ),
  ] as Mcp[],
  tools: Object.entries(toolSeed).flatMap(([name, list]) =>
    list.map(([tool, description, review]) => ({
      id: `tol_${name}_${tool}`,
      mcpId: `mcp_${name}`,
      name: tool,
      description,
      review: review ?? 'reviewed',
    })),
  ) as Tool[],
  clients: [
    client({
      id: 'cre_gemini',
      name: 'Gemini',
      userEmail: OWNER,
      redirectUris: ['https://gemini.google.com/oauth/callback'],
      mcpToolGroupIds: ['grp_ops'],
      createdAt: now - 3 * HOUR,
      lastUsedAt: now - 12 * MIN,
    }),
    client({
      id: 'cre_claude',
      name: 'Claude',
      userEmail: OWNER,
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      access: [grant('grafana'), grant('time', undefined, true), grant('home-assistant', ['get_states'])],
      lastUsedAt: now - 2 * MIN,
    }),
    client({
      id: 'cre_vscode',
      name: 'Visual Studio Code',
      userEmail: OWNER,
      redirectUris: ['http://127.0.0.1:33418/', 'https://vscode.dev/redirect'],
      access: [grant('time')],
      lastUsedAt: now - 26 * HOUR,
    }),
    client({
      id: 'cre_anacla',
      name: 'Claude',
      userEmail: 'ana@rumahdata.example',
      listedUserId: 'usr_ana',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      lastUsedAt: now - 38 * MIN,
    }),
    client({
      id: 'cre_oldbot',
      name: 'Inspector',
      status: 'revoked',
      userEmail: OWNER,
      redirectUris: ['http://localhost:6274/oauth/callback'],
      lastUsedAt: now - 20 * DAY,
    }),
  ] as Client[],
  keys: [
    {
      id: 'key_ci',
      name: 'nightly-report',
      status: 'active',
      keyHint: 'emk_…7Qd2',
      expiresAt: now + 6 * DAY,
      access: [grant('grafana', ['query_prometheus'])],
      mcpToolGroupIds: [],
      lastUsedAt: now - 9 * HOUR,
    },
    {
      id: 'key_n8n',
      name: 'n8n-automation',
      status: 'active',
      keyHint: 'emk_…mX0a',
      expiresAt: now + 212 * DAY,
      access: [],
      mcpToolGroupIds: ['grp_family'],
      lastUsedAt: now - 51 * MIN,
    },
    {
      id: 'key_old',
      name: 'old-raspberry',
      status: 'revoked',
      keyHint: 'emk_…p91c',
      expiresAt: now + 80 * DAY,
      access: [],
      mcpToolGroupIds: [],
      lastUsedAt: now - 60 * DAY,
    },
  ] as ApiKey[],
  users: [
    {
      id: 'usr_ana',
      email: 'ana@rumahdata.example',
      name: 'Ana Prameswari',
      mcpToolGroupIds: ['grp_family'],
      access: [grant('grafana', ['search_dashboards'])],
      invitation: 'accepted',
    },
    {
      id: 'usr_yoga',
      email: 'yoga.setiawan@rumahdata.example',
      name: 'Yoga Setiawan',
      mcpToolGroupIds: ['grp_ops'],
      access: [],
      invitation: 'accepted',
    },
    {
      id: 'usr_lintang',
      email: 'lintang@rumahdata.example',
      name: null,
      mcpToolGroupIds: ['grp_family'],
      access: [],
      invitation: 'failed',
    },
  ] as User[],
  groups: [
    {
      id: 'grp_family',
      name: 'family',
      label: 'Family devices',
      link: { enabled: false, hostname: null },
      prefixes: [],
      access: [grant('home-assistant', ['get_states', 'turn_on', 'turn_off']), grant('time', undefined, true)],
    },
    {
      id: 'grp_ops',
      name: 'ops',
      label: null,
      link: { enabled: true, hostname: 'mcp-ops' },
      prefixes: [{ mcpId: 'mcp_postgres', prefix: 'db' }],
      access: [grant('grafana'), grant('postgres')],
    },
  ] as McpToolGroup[],
  addresses: [
    { type: 'tunnel', name: 'exposemcp-5f0c1c9e', status: 'ok' },
    { type: 'dns_record', name: `hub.${DOMAIN}`, status: 'ok' },
    { type: 'redirect_uri', name: `https://hub.${DOMAIN}/auth/callback`, status: 'ok' },
    ...['grafana', 'home-assistant', 'time', 'paperless'].flatMap((name) => [
      {
        type: 'dns_record',
        name: `mcp-${name}.${DOMAIN}`,
        status: name === 'paperless' ? 'missing' : 'ok',
        mcpId: `mcp_${name}`,
      },
      { type: 'oauth_resource', name: `https://mcp-${name}.${DOMAIN}/mcp`, status: 'ok', mcpId: `mcp_${name}` },
    ]),
    { type: 'dns_record', name: `mcp-ops.${DOMAIN}`, status: 'ok', mcpToolGroupId: 'grp_ops' },
  ] as Address[],
  integrations: { loki: null as { url: string; username: string; tenant: string } | null },
  activity: seedActivity(),
});

/** Builds a list of sample tool calls, newest first. */
function seedActivity(): Activity[] {
  const callers: [string | null, string, Activity['credentialType'], [string, string][]][] = [
    [
      OWNER,
      'Claude',
      'oauth_grant',
      [
        ['grafana', 'query_prometheus'],
        ['grafana', 'search_dashboards'],
        ['time', 'get_current_time'],
        ['home-assistant', 'get_states'],
      ],
    ],
    [
      'ana@rumahdata.example',
      'Claude',
      'oauth_grant',
      [
        ['home-assistant', 'turn_on'],
        ['home-assistant', 'turn_off'],
        ['home-assistant', 'get_states'],
      ],
    ],
    [
      null,
      'n8n-automation',
      'api_key',
      [
        ['home-assistant', 'get_states'],
        ['time', 'get_current_time'],
      ],
    ],
    [null, 'nightly-report', 'api_key', [['grafana', 'query_prometheus']]],
    [
      OWNER,
      'Gemini',
      'oauth_grant',
      [
        ['grafana', 'get_dashboard'],
        ['grafana', 'list_alert_rules'],
      ],
    ],
  ];
  const rows: Activity[] = [];
  let time = now - 2 * MIN;
  for (let i = 0; i < 132; i++) {
    const [userEmail, credentialName, credentialType, calls] = callers[(i * 3 + (i >> 1)) % callers.length]!;
    const [name, tool] = calls[(i >> 2) % calls.length]!;
    const result: Result = i % 23 === 6 ? 'denied' : i % 17 === 4 ? 'failed' : i % 41 === 11 ? 'cancelled' : 'success';
    rows.push({
      id: `act_${i}`,
      time,
      userEmail,
      credentialName,
      credentialType,
      mcpId: `mcp_${name}`,
      mcp: name,
      mcpToolGroup: credentialName === 'Gemini' ? 'ops' : null,
      tool:
        result === 'denied'
          ? name === 'grafana'
            ? 'update_dashboard'
            : name === 'time'
              ? 'convert_time'
              : 'set_temperature'
          : tool,
      result,
      code: result === 'denied' ? 'tool_not_found' : result === 'failed' ? 'mcp_unavailable' : null,
      durationMs: result === 'denied' ? 3 : 40 + ((i * 173) % 1900),
      requestId: `${(0x5a31c0de + i * 7919).toString(16)}-4c1e-4b7a-9d02-${(0xa1b2c3d4e5 + i * 104729).toString(16).padStart(12, '0')}`,
    });
    time -= (6 + ((i * 37) % 160)) * MIN;
  }
  return rows;
}

/** Returns the public address of an MCP. */
export const urlOf = (m: Mcp): string => `https://${m.hostname}.${DOMAIN}/mcp`;
/** Finds a Relay by ID. */
export const relayOf = (id: string): Relay | undefined => db.relays.find((r) => r.id === id);
/** Finds an MCP by ID. */
export const mcpOf = (id: string): Mcp | undefined => db.mcps.find((m) => m.id === id);
/** Returns all tools of an MCP. */
export const toolsOf = (mcpId: string): Tool[] => db.tools.filter((t) => t.mcpId === mcpId);
/** Tells if an active key expires soon. */
export const expiresSoon = (key: ApiKey): boolean => key.status === 'active' && key.expiresAt - now < EXPIRES_SOON_MS;
/** Finds an MCP tool group by ID. */
export const groupOf = (id: string): McpToolGroup | undefined => db.groups.find((g) => g.id === id);

export const unreviewedTools = computed(() => db.tools.filter((t) => t.review !== 'reviewed'));
export const brokenAddresses = computed(() => db.addresses.filter((a) => a.status !== 'ok'));

/** The access that counts for an app: its own for the owner, the one of the person for listed people, else none. */
export function clientTools(c: Client): EffectiveTool[] {
  if (c.userEmail === OWNER) {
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
        detail: k.keyHint,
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
      { type: 'dns_record', name: `${m.hostname}.${DOMAIN}`, status: 'ok', mcpId: m.id },
      { type: 'oauth_resource', name: urlOf(m), status: 'ok', mcpId: m.id },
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
export const linkUrlOf = (g: McpToolGroup): string | null =>
  g.link.hostname && `https://${g.link.hostname}.${DOMAIN}/mcp`;
/** Returns the prefix of an MCP in a group link. */
export const prefixOf = (g: McpToolGroup, mcpId: string): string =>
  g.prefixes.find((p) => p.mcpId === mcpId)?.prefix ?? mcpOf(mcpId)?.name ?? '';
/** Tells if another MCP or group link has this hostname, also while it is private or off. */
export const hostnameTaken = (hostname: string, ownId: string): boolean =>
  hostname === 'hub' ||
  db.mcps.some((m) => m.id !== ownId && m.hostname === hostname) ||
  db.groups.some((g) => g.id !== ownId && g.link.hostname === hostname);

/** Saves a group link together with its DNS record. */
export function setLink(g: McpToolGroup, link: GroupLink): void {
  g.link = link;
  db.addresses = db.addresses.filter((a) => a.mcpToolGroupId !== g.id);
  if (link.enabled) {
    db.addresses.push({
      type: 'dns_record',
      name: `${link.hostname}.${DOMAIN}`,
      status: 'ok',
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

/** Identifies what a configuration starts or reaches, to notice a change of the target. */
export const configKey = (c: Config): string =>
  JSON.stringify(c.kind === 'url' ? [c.url, c.type] : [c.command, c.args, c.env]);
/** Lists the names of all secrets that a configuration refers to. */
export const secretNames = (c: Config): string[] => {
  const text = c.kind === 'url' ? [c.url, ...c.headers.map((h) => h.value)] : [...c.args, ...c.env.map((e) => e.value)];
  return [...new Set(text.flatMap((t) => [...t.matchAll(/\$\{([A-Za-z_]\w*)}/g)].map((m) => m[1]!)))];
};
