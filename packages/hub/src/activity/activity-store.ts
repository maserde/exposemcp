import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, renameSync, rmSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import Sqlite from 'better-sqlite3';
import type { Logger } from 'pino';
import { HttpProblem } from '../http/problem.ts';
import type { ActivityItem, ActivityQuery } from './activity-schema.ts';

const HOUR_MS = 60 * 60_000;
const BATCH = 1000;
const SIDECARS = ['', '-wal', '-shm'];
const COLUMNS =
  'time, userEmail, credentialId, credentialName, credentialType, mcpId, mcp, tool, result, code, durationMs, requestId';
const MIGRATIONS = [
  `CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time TEXT NOT NULL, userEmail TEXT, credentialId TEXT NOT NULL, credentialName TEXT NOT NULL,
    credentialType TEXT NOT NULL, mcpId TEXT NOT NULL, mcp TEXT NOT NULL, tool TEXT NOT NULL,
    result TEXT NOT NULL, code TEXT, durationMs INTEGER NOT NULL, requestId TEXT NOT NULL
  );
  CREATE INDEX activity_time ON activity(time, id);
  CREATE INDEX activity_user ON activity(userEmail, time, id);
  CREATE INDEX activity_credential ON activity(credentialId, time, id);
  CREATE INDEX activity_mcp ON activity(mcpId, time, id);
  CREATE INDEX activity_result ON activity(result, time, id);`,
];

export class ActivityStore {
  readonly #db: Sqlite.Database;
  readonly #insert: Sqlite.Statement;
  #timer?: NodeJS.Timeout;
  #cleaning?: Promise<void>;
  #closed = false;

  constructor(db: Sqlite.Database) {
    this.#db = db;
    this.#insert = db.prepare(
      `INSERT INTO activity (${COLUMNS}) VALUES (${COLUMNS.split(', ')
        .map((name) => `@${name}`)
        .join(', ')})`,
    );
  }

  record(item: Omit<ActivityItem, 'id'>): void {
    this.#insert.run(item);
  }

  list({ limit, cursor, userEmail, credentialId, mcpId, result, from, to }: ActivityQuery) {
    const conditions: string[] = [];
    const values: (string | number)[] = [];
    const hasUserOrCredential = userEmail !== undefined || credentialId !== undefined;
    // Unary plus makes SQLite prefer user or credential indexes over MCP, and all three over result.
    const mcpFilter = hasUserOrCredential ? '+mcpId = ?' : 'mcpId = ?';
    const resultFilter = hasUserOrCredential || mcpId !== undefined ? '+result = ?' : 'result = ?';
    for (const [condition, value] of [
      ['userEmail = ?', userEmail?.toLowerCase()],
      ['credentialId = ?', credentialId],
      [mcpFilter, mcpId],
      [resultFilter, result],
      ['time >= ?', from && new Date(from).toISOString()],
      ['time < ?', to && new Date(to).toISOString()],
    ] as const) {
      if (value !== undefined) {
        conditions.push(condition);
        values.push(value);
      }
    }
    if (cursor !== undefined) {
      const match = /^act_(\d+)$/.exec(cursor);
      const anchor =
        match && this.#db.prepare<[string], { time: string }>('SELECT time FROM activity WHERE id = ?').get(match[1]!);
      if (!anchor) {
        return { items: [], nextCursor: null };
      }
      // The ID breaks time ties, so newly inserted rows above the cursor do not shift the next page.
      conditions.push('(time, id) < (?, ?)');
      values.push(anchor.time, Number(match[1]));
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT 'act_' || id AS id, ${COLUMNS} FROM activity ${where} ORDER BY time DESC, activity.id DESC LIMIT ?`;
    const items = this.#db.prepare<(string | number)[], ActivityItem>(sql).all(...values, limit + 1);
    if (items.length <= limit) {
      return { items, nextCursor: null };
    }
    items.pop();
    return { items, nextCursor: items.at(-1)!.id };
  }

  startCleanup(days: number, logger: Logger): void {
    const run = () => {
      if (!this.#cleaning && !this.#closed) {
        this.#cleaning = this.cleanup(days)
          .catch((error: unknown) => {
            logger.error(
              { event: 'activity_cleanup_failed', requestId: randomUUID(), error },
              'Could not clean up activity',
            );
          })
          .finally(() => {
            this.#cleaning = undefined;
          });
      }
    };
    run();
    this.#timer = setInterval(run, HOUR_MS).unref();
  }

  async cleanup(days: number, maximum = 500_000): Promise<void> {
    const cutoff = new Date(Math.max(0, Date.now() - days * 24 * HOUR_MS)).toISOString();
    const remove = this.#db.prepare(
      'DELETE FROM activity WHERE id IN (SELECT id FROM activity WHERE time < ? ORDER BY time, id LIMIT ?)',
    );
    while (!this.#closed && remove.run(cutoff, BATCH).changes === BATCH) {
      await setImmediate();
    }
    const { count } = this.#db.prepare<[], { count: number }>('SELECT count(*) AS count FROM activity').get()!;
    const trim = this.#db.prepare(
      'DELETE FROM activity WHERE id IN (SELECT id FROM activity ORDER BY time, id LIMIT ?)',
    );
    for (let rest = count - maximum; !this.#closed && rest > 0; rest -= BATCH) {
      trim.run(Math.min(rest, BATCH));
      await setImmediate();
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#timer);
    await this.#cleaning;
    this.#db.close();
  }
}

class ActivityIntegrityError extends Error {}

/** Quarantine only when SQLite detects corruption, never for access or version errors. */
function damaged(error: unknown): boolean {
  return (
    error instanceof ActivityIntegrityError ||
    (error instanceof Sqlite.SqliteError &&
      (error.code === 'SQLITE_NOTADB' || /^SQLITE_CORRUPT(?:_|$)/.test(error.code ?? '')))
  );
}

function exists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

function open(file: string): ActivityStore {
  if (exists(file)) {
    const check = new Sqlite(file, { readonly: true, fileMustExist: true, timeout: 0 });
    try {
      const version = check.pragma('user_version', { simple: true }) as number;
      if (version < 0 || version > MIGRATIONS.length) {
        throw new Error('The activity database contains unknown migrations.');
      }
      // Reading the header alone misses damage to data pages.
      const integrity = check.pragma('quick_check(1)', { simple: true });
      if (integrity !== 'ok') {
        throw new ActivityIntegrityError(`SQLite quick_check: ${String(integrity)}`);
      }
    } finally {
      check.close();
    }
  } else {
    closeSync(openSync(file, 'wx', 0o600));
  }
  const db = new Sqlite(file, { fileMustExist: true, timeout: 0 });
  try {
    const version = db.pragma('user_version', { simple: true }) as number;
    db.transaction(() => {
      for (let i = version; i < MIGRATIONS.length; i++) {
        db.exec(MIGRATIONS[i]!);
        db.pragma(`user_version = ${i + 1}`);
      }
    })();
    db.pragma('journal_mode = WAL');
    return new ActivityStore(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openActivity(file: string, logger: Logger): ActivityStore | undefined {
  const detail = { requestId: randomUUID() };
  let failure: unknown;
  try {
    return open(file);
  } catch (error) {
    failure = error;
  }
  if (damaged(failure)) {
    logger.error(
      { ...detail, event: 'activity_database_damaged', error: failure },
      'Moving the damaged activity database aside',
    );
    try {
      for (const suffix of SIDECARS) {
        const previous = `${file}.damaged${suffix}`;
        rmSync(previous, { force: true });
        if (exists(file + suffix)) {
          renameSync(file + suffix, previous);
        }
      }
      return open(file);
    } catch (error) {
      failure = error;
    }
  }
  logger.error({ ...detail, event: 'activity_unavailable', error: failure }, 'Could not open the activity database');
  return undefined;
}

export function activityUnavailable(): HttpProblem {
  return new HttpProblem(503, 'activity_unavailable', 'Activity is unavailable.');
}
