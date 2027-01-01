import { computed } from 'vue';
import { sampleChanges } from './sample-changes.ts';
import { setSource } from './source.ts';
import { db, effectiveTools, hub, secretNames, urlOf } from './store.ts';
import type {
  Activity,
  Address,
  ApiKey,
  Client,
  Config,
  Grant,
  Mcp,
  McpToolGroup,
  OwnAccess,
  Relay,
  Result,
  Tool,
  User,
} from './types.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const DOMAIN = 'rumahdata.example';
const OWNER = `dimas@${DOMAIN}`;
const ANA = 'usr_ana';
const now = Date.now();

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
  hostname: `mcp-${name}.${DOMAIN}`,
  logInputs: false,
  status: 'online',
  hidden: false,
  uninstalled: false,
  revision: null,
  secretNames: secretNames(config),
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

const sample: typeof db = {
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
      userCount: 1,
      apiKeyCount: 0,
      clientCount: 1,
      prefixes: [],
      access: [grant('home-assistant', ['get_states', 'turn_on', 'turn_off']), grant('time', undefined, true)],
    },
    {
      id: 'grp_ops',
      name: 'ops',
      label: null,
      link: { enabled: true, hostname: `mcp-ops.${DOMAIN}` },
      userCount: 1,
      apiKeyCount: 0,
      clientCount: 1,
      prefixes: [{ mcpId: 'mcp_postgres', prefix: 'db' }],
      access: [grant('grafana'), grant('postgres')],
    },
  ] as McpToolGroup[],
  addresses: [
    { type: 'tunnel', name: 'exposemcp-5f0c1c9e', status: 'ok', error: null },
    { type: 'dns_record', name: `hub.${DOMAIN}`, status: 'ok', error: null },
    { type: 'redirect_uri', name: `https://hub.${DOMAIN}/auth/callback`, status: 'ok', error: null },
    ...['grafana', 'home-assistant', 'time', 'paperless'].flatMap((name) => [
      {
        type: 'dns_record',
        name: `mcp-${name}.${DOMAIN}`,
        status: name === 'paperless' ? 'missing' : 'ok',
        error: null,
        mcpId: `mcp_${name}`,
      },
      {
        type: 'oauth_resource',
        name: `https://mcp-${name}.${DOMAIN}/mcp`,
        status: 'ok',
        error: null,
        mcpId: `mcp_${name}`,
      },
    ]),
    { type: 'dns_record', name: `mcp-ops.${DOMAIN}`, status: 'ok', error: null, mcpToolGroupId: 'grp_ops' },
  ] as Address[],
  integrations: [
    {
      name: 'workos',
      configured: true,
      settings: { clientId: 'client_01JQ8V3K', authkitUrl: `https://auth.${DOMAIN}` },
    },
    { name: 'cloudflare', configured: true, settings: {} },
    { name: 'loki', configured: false, settings: null },
  ],
};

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
    const owner = credentialType === 'api_key' ? sample.keys : sample.clients;
    rows.push({
      id: `act_${i}`,
      credentialId: owner.find((c) => c.name === credentialName && (!('userEmail' in c) || c.userEmail === userEmail))!
        .id,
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

const calls = seedActivity();

/** What the invited person of the prototype sees. */
export const anasAccess = computed<OwnAccess | null>(() => {
  const ana = db.users.find((u) => u.id === ANA);
  if (!ana) {
    return null;
  }
  const tools = effectiveTools(ana).map((e) => e.tool);
  return {
    email: ana.email,
    mcps: db.mcps
      .filter((m) => m.exposed && tools.some((t) => t.mcpId === m.id))
      .map((m) => ({ ...m, url: urlOf(m), tools: tools.filter((t) => t.mcpId === m.id) })),
    clients: db.clients.filter((c) => c.listedUserId === ANA),
  };
});

/** Fills the pages with sample data. */
export function useSampleData(signOut: () => void): void {
  Object.assign(hub, {
    address: `https://hub.${DOMAIN}`,
    email: OWNER,
    roleName: 'Owner',
    ownerEmail: OWNER,
    addressCheck: 'done',
    readAt: now,
  });
  Object.assign(db, sample);
  setSource({
    calls: async ({ credentialId, mcpId, result, from = 0 }, limit, cursor) => {
      const start = Number(cursor ?? 0);
      const found = calls.filter(
        (c) =>
          (!credentialId || c.credentialId === credentialId) &&
          (!mcpId || c.mcpId === mcpId) &&
          (!result || c.result === result) &&
          c.time > from,
      );
      const end = start + limit;
      return { items: found.slice(start, end), nextCursor: end < found.length ? String(end) : null };
    },
    readConfiguration: async () => {},
    refresh: async () => {},
    signOut: async () => signOut(),
    changes: sampleChanges,
  });
}
