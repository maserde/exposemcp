import Sqlite from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';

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

export interface Database {
  relays: RelayTable;
  pairing_tokens: PairingTokenTable;
}

/** Opens SQLite with foreign-key checks and WAL for persistent files. */
export function openDatabase(file: string): Kysely<Database> {
  return new Kysely({
    dialect: new SqliteDialect({
      database: async () => {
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
