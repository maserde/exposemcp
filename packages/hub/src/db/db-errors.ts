export const dbErrors = {
  /** The database contains unknown migrations. */
  unknownMigrations: (): Error =>
    new Error('The database contains unknown migrations. Use a newer version of the Hub.'),
  /** The migration history is incomplete or out of order. */
  invalidMigrationOrder: (): Error => new Error('The database migration history is incomplete or out of order.'),
  /** The database could not be backed up before migrations. */
  preMigrationBackupFailed: (error: unknown): Error =>
    new Error(
      `Could not back up the database before migrations. The database was not changed. ${error instanceof Error ? error.message : ''}`.trim(),
      { cause: error },
    ),
  /** The backup is not a readable SQLite database. */
  damagedBackup: (): Error => new Error('The backup database is damaged or is not a SQLite database.'),
  /** The backup migration history could not be read. */
  invalidBackupMigrations: (): Error => new Error('The backup database has an invalid migration history.'),
  /** The backup has no applied Hub migrations. */
  unmigratedBackup: (): Error => new Error('The backup database is not a migrated Hub database.'),
};
