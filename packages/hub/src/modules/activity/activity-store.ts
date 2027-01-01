import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, renameSync, rmSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { databaseErrorCodes } from '@exposemcp/hub/db/db-constants.ts';
import { DAY_MS, fileSystemErrorCodes, fileSystemModes } from '@exposemcp/shared';
import Sqlite from 'better-sqlite3';
import type { Logger } from 'pino';
import {
  ACTIVITY_CLEANUP_BATCH_ROWS,
  ACTIVITY_CLEANUP_INTERVAL_MS,
  ACTIVITY_DATABASE_FILE_SUFFIXES,
  ACTIVITY_MAX_RETAINED_ROWS,
  activityLogEvents,
} from './activity-constants.ts';
import { ActivityIntegrityError, activityErrors } from './activity-errors.ts';
import type { ActivityItem, ActivityQuery } from './activity-schema.ts';

const COLUMNS =
  'time, userEmail, credentialId, credentialName, credentialType, mcpId, mcp, tool, result, code, durationMs, requestId, ' +
  'mcpToolGroupId, mcpToolGroup';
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
  `ALTER TABLE activity ADD COLUMN mcpToolGroupId TEXT;
  ALTER TABLE activity ADD COLUMN mcpToolGroup TEXT;`,
];

import type { Page } from '@exposemcp/hub/http/schemas.ts';

export class ActivityStore {
  private readonly db: Sqlite.Database;
  private readonly insert: Sqlite.Statement;
  private timer?: NodeJS.Timeout;
  private cleaning?: Promise<void>;
  private closed = false;

  constructor(db: Sqlite.Database) {
    this.db = db;
    this.insert = db.prepare(
      `INSERT INTO activity (${COLUMNS}) VALUES (${COLUMNS.split(', ')
        .map((name) => `@${name}`)
        .join(', ')})`,
    );
  }

  /** Writes one tool call activity record and lets SQLite assign its ID. */
  record(item: Omit<ActivityItem, 'id'>): void {
    this.insert.run(item);
  }

  /** Returns a filtered page of activity, newest first, with a cursor for older records. */
  list({ limit, cursor, userEmail, credentialId, mcpId, result, from, to }: ActivityQuery): Page<ActivityItem> {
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
        match && this.db.prepare<[string], { time: string }>('SELECT time FROM activity WHERE id = ?').get(match[1]!);
      if (!anchor) {
        return { items: [], nextCursor: null };
      }
      // The ID breaks time ties, so newly inserted rows above the cursor do not shift the next page.
      conditions.push('(time, id) < (?, ?)');
      values.push(anchor.time, Number(match[1]));
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT 'act_' || id AS id, ${COLUMNS} FROM activity ${where} ORDER BY time DESC, activity.id DESC LIMIT ?`;
    const items = this.db.prepare<(string | number)[], ActivityItem>(sql).all(...values, limit + 1);
    if (items.length <= limit) {
      return { items, nextCursor: null };
    }
    items.pop();
    return { items, nextCursor: items.at(-1)!.id };
  }

  /** Schedules activity cleanup immediately and periodically without overlapping cleanup jobs. */
  startCleanup(days: number, logger: Logger): void {
    /** Starts cleanup only when the store is open and no cleanup is running. */
    const run = (): void => {
      if (!this.cleaning && !this.closed) {
        this.cleaning = this.cleanup(days)
          .catch((error: unknown) => {
            logger.error(
              { event: activityLogEvents.activityCleanupFailed.event, requestId: randomUUID(), error },
              activityLogEvents.activityCleanupFailed.message,
            );
          })
          .finally(() => {
            this.cleaning = undefined;
          });
      }
    };
    run();
    this.timer = setInterval(run, ACTIVITY_CLEANUP_INTERVAL_MS).unref();
  }

  /** Removes expired activity and trims the oldest remaining records to the configured row limit. */
  async cleanup(days: number, maximum: number = ACTIVITY_MAX_RETAINED_ROWS): Promise<void> {
    const cutoff = new Date(Math.max(0, Date.now() - days * DAY_MS)).toISOString();
    const remove = this.db.prepare(
      'DELETE FROM activity WHERE id IN (SELECT id FROM activity WHERE time < ? ORDER BY time, id LIMIT ?)',
    );
    while (!this.closed && remove.run(cutoff, ACTIVITY_CLEANUP_BATCH_ROWS).changes === ACTIVITY_CLEANUP_BATCH_ROWS) {
      await setImmediate();
    }
    const { count } = this.db.prepare<[], { count: number }>('SELECT count(*) AS count FROM activity').get()!;
    const trim = this.db.prepare(
      'DELETE FROM activity WHERE id IN (SELECT id FROM activity ORDER BY time, id LIMIT ?)',
    );
    for (let rest = count - maximum; !this.closed && rest > 0; rest -= ACTIVITY_CLEANUP_BATCH_ROWS) {
      trim.run(Math.min(rest, ACTIVITY_CLEANUP_BATCH_ROWS));
      await setImmediate();
    }
  }

  /** Stops scheduled cleanup, waits for any running cleanup, and closes the SQLite store. */
  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    await this.cleaning;
    this.db.close();
  }
}

/** Quarantine only when SQLite detects corruption, never for access or version errors. */
function damaged(error: unknown): boolean {
  return (
    error instanceof ActivityIntegrityError ||
    (error instanceof Sqlite.SqliteError &&
      (error.code === databaseErrorCodes.sqliteNotDatabase || /^SQLITE_CORRUPT(?:_|$)/.test(error.code ?? '')))
  );
}

/** Checks whether the activity path exists and propagates filesystem errors other than a missing path. */
function exists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
      return false;
    }
    throw error;
  }
}

/** Opens the activity store after checking an existing database and applying any pending migrations. */
function open(file: string): ActivityStore {
  if (exists(file)) {
    const check = new Sqlite(file, { readonly: true, fileMustExist: true, timeout: 0 });
    try {
      const version = check.pragma('user_version', { simple: true }) as number;
      if (version < 0 || version > MIGRATIONS.length) {
        throw activityErrors.unknownMigrations();
      }
      // Reading the header alone misses damage to data pages.
      const integrity = check.pragma('quick_check(1)', { simple: true });
      if (integrity !== 'ok') {
        throw activityErrors.integrityCheckFailed(integrity);
      }
    } finally {
      check.close();
    }
  } else {
    closeSync(openSync(file, 'wx', fileSystemModes.ownerOnlyFileMode));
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

/** Opens activity storage, setting aside a damaged database when possible and returning undefined if recovery fails. */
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
      { ...detail, event: activityLogEvents.activityDatabaseDamaged.event, error: failure },
      activityLogEvents.activityDatabaseDamaged.message,
    );
    try {
      for (const suffix of ACTIVITY_DATABASE_FILE_SUFFIXES) {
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
  logger.error(
    { ...detail, event: activityLogEvents.activityUnavailable.event, error: failure },
    activityLogEvents.activityUnavailable.message,
  );
  return undefined;
}
