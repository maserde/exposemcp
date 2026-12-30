import Sqlite from 'better-sqlite3';
import { type Generated, Kysely, SqliteDialect } from 'kysely';

export interface RelayTable {
  id: string;
  name: string;
  public_key: string | null;
  paired_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PairingTokenTable {
  id: string;
  relay_id: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface SettingTable {
  name: string;
  value: string;
  updated_at: string;
}

/** Yes/no values are 0 or 1, because SQLite has no boolean type (BE-14). */
export interface McpTable {
  id: string;
  relay_id: string;
  name: string;
  hostname: string | null;
  exposed: number;
  log_inputs: number;
  created_at: string;
  updated_at: string;
}

export interface ToolTable {
  id: string;
  mcp_id: string;
  name: string;
  definition: string;
  /** The definition that the owner last saw. Null for a new tool (BE-21). */
  reviewed_definition: string | null;
  created_at: string;
  updated_at: string;
}

export interface CredentialTable {
  id: string;
  type: 'api_key' | 'oauth_grant';
  name: string;
  status: 'pending' | 'active' | 'revoked';
  /** Only for API keys. */
  key_hash: string | null;
  key_hint: string | null;
  expires_at: string | null;
  /** Only for clients. */
  user_id: string | null;
  user_email: string | null;
  client_id: string | null;
  redirect_uris: string | null;
  requested_mcp_id: string | null;
  last_used_at: Generated<string | null>;
  disconnected_at: Generated<string | null>;
  created_at: string;
  updated_at: string;
}

/** Later registrations of an app that the owner wants to remember (BE-46). */
export interface CredentialClientTable {
  credential_id: string;
  user_id: string;
  client_id: string;
}

export interface CredentialMcpTable {
  credential_id: string;
  mcp_id: string;
  include_future_tools: number;
}

export interface CredentialToolTable {
  credential_id: string;
  tool_id: string;
}

/** People on the users list. Their apps connect with the access of the person (BE-60, BE-103). */
export interface UserTable {
  /** The ID of this entry. It is not `credentials.user_id`, which is the ID of the person at WorkOS. */
  id: string;
  /** Always lowercase. WorkOS decides whether it is verified, so that is not saved here. */
  email: string;
  login_user_id: string | null;
  name: string | null;
  picture_url: string | null;
  role_id: Generated<string | null>;
  created_at: string;
  updated_at: string;
}

export interface UserMcpTable {
  user_id: string;
  mcp_id: string;
  include_future_tools: Generated<number>;
}

export interface McpToolGroupTable {
  label: Generated<string | null>;
  link_hostname: Generated<string | null>;
  link_enabled: Generated<number>;
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface RoleTable {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

/** Everything that the Hub creates at Cloudflare and WorkOS (BE-18). */
export type ExternalResourceType = 'tunnel' | 'dns_record' | 'oauth_resource' | 'redirect_uri';

/** What the Hub created at Cloudflare and WorkOS (BE-18). */
export interface ExternalResourceTable {
  type: ExternalResourceType;
  name: string;
  external_id: string | null;
  created_at: string;
}

export interface OAuthRecordTable {
  model: string;
  id_hash: string;
  grant_id: string | null;
  uid: string | null;
  payload: string;
  consumed_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface OAuthLoginTable {
  grant_id: string;
  user_id: string;
  client_id: string;
  email: string;
  email_verified: number;
  name: string | null;
  picture_url: string | null;
  refresh_token: string | null;
  identity_confirmed_at: string | null;
  checked_at: string | null;
  created_at: string;
}

export interface ConsoleSessionTable {
  id_hash: string;
  user_id: string;
  payload: string;
  checked_at: string;
  expires_at: string;
  created_at: string;
}

export interface Database {
  console_sessions: ConsoleSessionTable;
  oauth_records: OAuthRecordTable;
  oauth_logins: OAuthLoginTable;
  relays: RelayTable;
  pairing_tokens: PairingTokenTable;
  settings: SettingTable;
  mcps: McpTable;
  tools: ToolTable;
  credentials: CredentialTable;
  credential_clients: CredentialClientTable;
  credential_mcps: CredentialMcpTable;
  credential_tools: CredentialToolTable;
  users: UserTable;
  roles: RoleTable;
  role_actions: { role_id: string; action: string };
  user_mcps: UserMcpTable;
  user_tools: { user_id: string; tool_id: string };
  mcp_tool_groups: McpToolGroupTable;
  mcp_tool_group_prefixes: { mcp_tool_group_id: string; mcp_id: string; prefix: string };
  mcp_tool_group_mcps: { mcp_tool_group_id: string; mcp_id: string; include_future_tools: number };
  mcp_tool_group_tools: { mcp_tool_group_id: string; tool_id: string };
  user_mcp_tool_groups: { user_id: string; mcp_tool_group_id: string };
  credential_mcp_tool_groups: { credential_id: string; mcp_tool_group_id: string };
  external_resources: ExternalResourceTable;
}

/** Opens SQLite with foreign-key checks and WAL for persistent files. */
export function openDatabase(file: string): Kysely<Database> {
  return new Kysely({
    dialect: new SqliteDialect({
      /** Opens SQLite with foreign key enforcement and WAL mode, closing it if initialization fails. */
      database: async (): Promise<Sqlite.Database> => {
        const sqlite = new Sqlite(file);
        try {
          sqlite.pragma('foreign_keys = ON');
          sqlite.pragma('journal_mode = WAL');
          return sqlite;
        } catch (cause) {
          sqlite.close();
          throw cause;
        }
      },
    }),
  });
}
