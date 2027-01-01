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
  status: 'pending' | 'active' | 'revoked';
  userEmail: string;
  listedUserId: string | null;
  clientId: string;
  redirectUris: string[];
  requestedMcpId: string;
  rememberApp: boolean;
  access: Grant[];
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

export interface McpToolGroup {
  id: string;
  name: string;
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
}
