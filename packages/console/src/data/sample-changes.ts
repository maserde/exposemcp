import type { Changes, HolderKind } from './changes.ts';
import { db, domain, forgetMcp, isOwnerApp, removeGroup, setExposed, setLink, uid } from './store.ts';
import type { ApiKey, Client, Integration, Mcp, User } from './types.ts';

const KEY_HINT_CHARS = 4;

/** Returns random text for a sample secret. */
const randomText = (): string => crypto.randomUUID().replaceAll('-', '');
/** Finds a person, API key or app of the sample data. */
const holderOf = (kind: HolderKind, id: string): User | ApiKey | Client =>
  [...{ user: db.users, key: db.keys, client: db.clients }[kind]].find((h) => h.id === id)!;
/** Returns the sample data object of an MCP. */
const own = (mcp: Mcp): Mcp => db.mcps.find(({ id }) => id === mcp.id)!;
/** Saves the settings of an integration, or takes them away. */
const putIntegration = (name: Integration['name'], settings: Integration['settings']): void => {
  const others = db.integrations.filter((i) => i.name !== name);
  db.integrations = [...others, { name, configured: settings !== null, settings }];
};

/** Changes the sample data of the prototype. Nothing leaves the page. */
export const sampleChanges: Changes = {
  addRelay: async (name) => {
    const id = uid('rel');
    db.relays.push({ id, name, status: 'offline', managementLevel: null, pairedAt: null });
    return id;
  },
  pairingToken: async () => `ptk_${randomText()}`,
  removeRelay: async ({ id }) => {
    for (const mcp of db.mcps.filter((m) => m.relayId === id)) {
      forgetMcp(mcp.id);
    }
    db.relays = db.relays.filter((r) => r.id !== id);
  },

  addMcp: async ({ relayId, name, config }) => {
    const id = uid('mcp');
    db.mcps.push({
      id,
      name,
      relayId,
      config,
      exposed: false,
      hostname: null,
      logInputs: false,
      status: 'online',
      hidden: false,
      uninstalled: false,
      revision: null,
      secretNames: [],
    });
    for (const tool of ['search', 'read_item']) {
      const description = 'Sample tool reported by the Relay';
      db.tools.push({ id: uid('tol'), mcpId: id, name: tool, description, review: 'reviewed' });
    }
    return id;
  },
  replaceConfiguration: async (mcp, config) => {
    Object.assign(own(mcp), { config, hidden: false });
  },
  updateMcp: async (mcp, { exposed, hostname, logInputs }) => {
    const saved = own(mcp);
    saved.hostname = hostname ?? saved.hostname ?? `mcp-${saved.name}.${domain()}`;
    saved.logInputs = logInputs ?? saved.logInputs;
    setExposed(saved, exposed ?? saved.exposed);
  },
  uninstallMcp: async (mcp) => {
    setExposed(own(mcp), false);
    Object.assign(own(mcp), { uninstalled: true, status: 'offline' });
  },
  forgetMcp: async ({ id }) => forgetMcp(id),
  reviewTools: async (toolIds) => {
    for (const tool of db.tools.filter((t) => toolIds.includes(t.id))) {
      tool.review = 'reviewed';
    }
  },

  saveAccess: async (kind, id, next) => {
    Object.assign(holderOf(kind, id), next);
  },
  setClientStatus: async ({ id }, status) => {
    db.clients.find((c) => c.id === id)!.status = status;
  },
  forgetClient: async ({ id }) => {
    db.clients = db.clients.filter((c) => c.id !== id);
  },
  disconnectOwnClient: async (id) => {
    db.clients = db.clients.filter((c) => c.id !== id);
  },

  addUser: async (email, access) => {
    const id = uid('usr');
    for (const c of db.clients.filter((x) => x.userEmail === email && !isOwnerApp(x))) {
      Object.assign(c, { listedUserId: id, access: [], mcpToolGroupIds: [] });
    }
    db.users.push({ id, email, name: null, ...access, invitation: 'sent' });
    return { status: 'sent' };
  },
  inviteUser: async ({ id }) => {
    db.users.find((u) => u.id === id)!.invitation = 'sent';
    return { status: 'sent' };
  },
  removeUser: async ({ id }) => {
    for (const c of db.clients.filter((x) => x.listedUserId === id)) {
      Object.assign(c, { status: 'revoked', listedUserId: null });
    }
    db.users = db.users.filter((u) => u.id !== id);
  },

  addGroup: async (name, access) => {
    const id = uid('grp');
    const link = { enabled: false, hostname: null };
    const counts = { userCount: 0, apiKeyCount: 0, clientCount: 0 };
    db.groups.push({ id, name, label: null, link, prefixes: [], access, ...counts });
    return id;
  },
  updateGroup: async (id, change) => {
    const group = db.groups.find((g) => g.id === id)!;
    const prefixes = group.prefixes.filter((p) => change.access.some((a) => a.mcpId === p.mcpId));
    Object.assign(group, change, { prefixes });
  },
  saveGroupLink: async ({ id }, { enabled, slug, prefixes }) => {
    const group = db.groups.find((g) => g.id === id)!;
    group.prefixes = prefixes.flatMap(({ mcpId, prefix }) => (prefix === null ? [] : [{ mcpId, prefix }]));
    setLink(group, { enabled, hostname: slug === undefined ? group.link.hostname : `mcp-${slug}.${domain()}` });
  },
  removeGroup: async ({ id }) => removeGroup(id),

  addKey: async (name, expiresAt, access) => {
    const key = `emk_sample_${randomText()}`;
    const id = uid('key');
    const keyHint = `emk_…${key.slice(-KEY_HINT_CHARS)}`;
    db.keys.unshift({ id, name, status: 'active', keyHint, expiresAt, ...access, lastUsedAt: null });
    return { id, key };
  },
  revokeKey: async (id) => {
    db.keys.find((k) => k.id === id)!.status = 'revoked';
  },
  removeKey: async (id) => {
    db.keys = db.keys.filter((k) => k.id !== id);
  },

  saveIntegration: async (name, settings) => putIntegration(name, settings),
  removeIntegration: async (name) => putIntegration(name, null),
  repairAddresses: async () => {
    for (const address of db.addresses) {
      address.status = 'ok';
    }
  },
  replaceHubKey: async () => {},
};
