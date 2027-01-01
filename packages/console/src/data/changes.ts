import type { Client, Config, Grant, Integration, Mcp, McpToolGroup, Relay, User } from './types.ts';

/** What a person, API key or app may use. */
export interface Access {
  access: Grant[];
  mcpToolGroupIds: string[];
}

/** What became of an invitation. With `link_only`, the owner sends the address. */
export type Invitation =
  { status: 'sent' } | { status: 'failed'; reason: string } | { status: 'link_only'; loginUrl: string };

export interface McpInput {
  relayId: string;
  name: string;
  config: Config;
  /** The values that were typed in, by name. */
  secrets: Record<string, string>;
}

export interface GroupLinkInput {
  enabled: boolean;
  /** The name in the address, or undefined to keep the address. */
  slug?: string;
  /** The prefix of each MCP. Null means the name of the MCP. */
  prefixes: { mcpId: string; prefix: string | null }[];
}

export type HolderKind = 'user' | 'key' | 'client';

/** Everything that a person can change. A change that fails throws an error with a text for the person. */
export interface Changes {
  /** Adds a Relay and returns its ID. */
  addRelay: (name: string) => Promise<string>;
  /** Creates a pairing token. */
  pairingToken: (relayId: string) => Promise<string>;
  removeRelay: (relay: Relay) => Promise<void>;
  /** Adds a private MCP on a Relay and returns its ID. */
  addMcp: (input: McpInput) => Promise<string>;
  /** Replaces the configuration on the Relay. The Hub hides the MCP when its target changes. */
  replaceConfiguration: (mcp: Mcp, config: Config, secrets: Record<string, string>) => Promise<void>;
  updateMcp: (mcp: Mcp, change: { exposed?: boolean; hostname?: string; logInputs?: boolean }) => Promise<void>;
  uninstallMcp: (mcp: Mcp) => Promise<void>;
  forgetMcp: (mcp: Mcp) => Promise<void>;
  reviewTools: (toolIds: string[]) => Promise<void>;
  /** Replaces the access of one holder. `before` is the access that the person saw. */
  saveAccess: (kind: HolderKind, id: string, next: Partial<Access>, before: Access) => Promise<void>;
  setClientStatus: (client: Client, status: Client['status']) => Promise<void>;
  forgetClient: (client: Client) => Promise<void>;
  /** Ends the login of an own app of a listed person. */
  disconnectOwnClient: (id: string) => Promise<void>;
  addUser: (email: string, access: Access) => Promise<Invitation>;
  inviteUser: (user: User) => Promise<Invitation>;
  removeUser: (user: User) => Promise<void>;
  /** Creates an MCP tool group and returns its ID. */
  addGroup: (name: string, access: Grant[]) => Promise<string>;
  updateGroup: (
    id: string,
    change: { name: string; label: string | null; access: Grant[] },
    before: Grant[],
  ) => Promise<void>;
  saveGroupLink: (group: McpToolGroup, input: GroupLinkInput) => Promise<void>;
  removeGroup: (group: McpToolGroup) => Promise<void>;
  /** Creates an API key and returns the key itself, which nobody can read again. */
  addKey: (name: string, expiresAt: number, access: Access) => Promise<{ id: string; key: string }>;
  revokeKey: (id: string) => Promise<void>;
  removeKey: (id: string) => Promise<void>;
  saveIntegration: (name: Integration['name'], settings: Record<string, string | null>) => Promise<void>;
  removeIntegration: (name: Integration['name']) => Promise<void>;
  repairAddresses: () => Promise<void>;
  replaceHubKey: () => Promise<void>;
}
