import type { Database } from '@exposemcp/hub/db/database.ts';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

const CONNECTION_TIMEOUT_MS = 3_000;

/** Runs one statement on the server of TEST_POSTGRES_URL. */
async function runOnServer(statement: string): Promise<void> {
  const client = new pg.Client({
    connectionString: process.env.TEST_POSTGRES_URL,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/**
 * Creates a database and a schema with the same name, only for one test file. A schema alone is not enough: a migration
 * reads the tables of all schemas in its database, and fails when another test file changes one at the same moment.
 */
export async function openTestPostgres(name: string): Promise<Kysely<Database>> {
  await runOnServer(`CREATE DATABASE ${name}`);
  const address = new URL(process.env.TEST_POSTGRES_URL!);
  address.pathname = `/${name}`;

  const connection = new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new pg.Pool({ connectionString: address.href, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS }),
    }),
  });
  await connection.schema.createSchema(name).execute();

  return connection;
}

/** Deletes the database of openTestPostgres, also when its connection never opened. */
export async function dropTestPostgres(name: string): Promise<void> {
  await runOnServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}
