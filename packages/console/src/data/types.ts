/** Sample shapes that follow the REST API of the Hub, with timestamps as numbers. Prototype-only fields are marked. */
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
  hostname: string;
  logInputs: boolean;
  status: Status;
  config: Config;
  /** Written by hand on the Relay: the Hub sees only names, not values. */
  hidden: boolean;
  /** Prototype only: the Relay no longer offers this MCP. */
  uninstalled: boolean;
}

export type Review = 'new' | 'changed' | 'reviewed';
export interface Tool {
  id: string;
  mcpId: string;
  name: string;
  description: string;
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
  clientId: string;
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
  keyHint: string;
  expiresAt: number;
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
  invitation: 'accepted' | 'sent' | 'failed';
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
}

export type Result = 'success' | 'failed' | 'denied' | 'cancelled';
export interface Activity {
  id: string;
  time: number;
  userEmail: string | null;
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
  status: 'ok' | 'changed' | 'missing';
  mcpId?: string;
  mcpToolGroupId?: string;
}
