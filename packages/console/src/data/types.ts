/** What the pages show. The shapes follow the REST API of the Hub, with times as numbers. Prototype-only fields are marked. */
export type Level = 'off' | 'url' | 'all';
export type Status = 'online' | 'offline';

export interface Relay {
  id: string;
  name: string;
  status: Status;
  managementLevel: Level | null;
  pairedAt: number | null;
}

export interface Pair {
  name: string;
  value: string;
}

export type Config =
  | { kind: 'url'; url: string; type: 'http' | 'sse'; headers: Pair[] }
  | { kind: 'command'; command: string; args: string[]; env: Pair[] };

export interface Mcp {
  id: string;
  name: string;
  relayId: string;
  exposed: boolean;
  /** The full hostname, or null before the MCP was public. */
  hostname: string | null;
  logInputs: boolean;
  status: Status;
  /** Null until it is read from the Relay. */
  config: Config | null;
  /** Written by hand on the Relay: the Hub sees only names, not values. */
  hidden: boolean;
  /** Prototype only: the Relay no longer offers this MCP. */
  uninstalled: boolean;
  /** The version of the configuration that was read, for a change of it. */
  revision: string | null;
  /** The secrets that the Relay has for this MCP. */
  secretNames: string[];
}

export type Review = 'new' | 'changed' | 'reviewed';
export interface Tool {
  id: string;
  mcpId: string;
  name: string;
  description: string | null;
  review: Review;
}

export interface Grant {
  mcpId: string;
  includeFutureTools: boolean;
  toolIds: string[];
}

export interface Client {
  id: string;
  name: string;
  status: 'active' | 'revoked';
  userEmail: string;
  listedUserId: string | null;
  clientId: string | null;
  redirectUris: string[];
  access: Grant[];
  /** Only apps of the owner have own groups. Apps of listed people follow the person. */
  mcpToolGroupIds: string[];
  createdAt: number;
  lastUsedAt: number | null;
}

export interface ApiKey {
  id: string;
  name: string;
  status: 'active' | 'revoked';
  keyHint: string | null;
  expiresAt: number | null;
  access: Grant[];
  mcpToolGroupIds: string[];
  lastUsedAt: number | null;
}

export interface User {
  id: string;
  email: string;
  name: string | null;
  mcpToolGroupIds: string[];
  access: Grant[];
  /** Prototype only: the Hub does not save the result of an invitation. */
  invitation: 'accepted' | 'sent' | 'failed' | null;
}

/** One public address for the tools of a group. The hostname stays while the link is off. */
export interface GroupLink {
  enabled: boolean;
  hostname: string | null;
}
/** The text before the first "_" in the tool names of a group link. */
export interface Prefix {
  mcpId: string;
  prefix: string;
}
export interface McpToolGroup {
  id: string;
  name: string;
  label: string | null;
  link: GroupLink;
  /** Only changed prefixes. Without one, an MCP uses its name. */
  prefixes: Prefix[];
  access: Grant[];
  userCount: number;
  apiKeyCount: number;
  clientCount: number;
}

export type Result = 'success' | 'failed' | 'denied' | 'cancelled';
export interface Activity {
  id: string;
  time: number;
  userEmail: string | null;
  credentialId: string;
  credentialName: string;
  credentialType: 'oauth_grant' | 'api_key';
  mcpId: string;
  mcp: string;
  /** The group whose link was called, or null for the address of an MCP. */
  mcpToolGroup: string | null;
  tool: string;
  result: Result;
  code: string | null;
  durationMs: number;
  requestId: string;
}

export interface Address {
  type: 'tunnel' | 'dns_record' | 'oauth_resource' | 'redirect_uri';
  name: string;
  status: 'ok' | 'external' | 'conflict' | 'changed' | 'missing' | 'not_created' | 'not_needed' | 'unknown';
  error: string | null;
  /** Prototype only: the MCP or group of the address. */
  mcpId?: string;
  mcpToolGroupId?: string;
}

export interface Integration {
  name: 'workos' | 'keycloak' | 'oidc' | 'cloudflare' | 'loki';
  configured: boolean;
  settings: Record<string, string | null> | null;
}

/** What a listed person can use and has connected. */
export interface OwnAccess {
  email: string;
  mcps: { id: string; name: string; url: string | null; status: Status; tools: { id: string; name: string }[] }[];
  clients: Pick<Client, 'id' | 'name' | 'status' | 'lastUsedAt'>[];
}
