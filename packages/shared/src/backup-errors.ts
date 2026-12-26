import { backupFormat } from './backup-constants.ts';
export const backupErrors = {
  /** The backup path is not a directory. */
  backupPathNotDirectory: (): Error => new Error('The backup directory is not a directory.'),
  /** The restore cannot replace a non-file target. */
  restoreTargetNotFile: (name: string): Error => new Error(`Cannot replace ${name} because it is not a file.`),
  /** Existing data requires explicit replacement. */
  replaceRequired: (): Error =>
    new Error('Data already exists. Add --replace to save the old files and restore this backup.'),
  /** The restore failed and its rollback also had failures. */
  rollbackFailed: (errors: readonly unknown[], directory: string): AggregateError =>
    new AggregateError(errors, `Restore rollback failed. Check the old files in ${directory}.`),
  /** The backup password confirmation did not match. */
  passwordMismatch: (): Error => new Error('Backup passwords do not match.'),
  /** The backup password is too short. */
  passwordTooShort: (): Error =>
    new Error(`The backup password must be at least ${backupFormat.minimumPasswordChars} characters.`),
  /** The files cannot be written to this backup. */
  invalidBackupFiles: (): Error => new Error('Invalid files for this backup.'),
  /** The backup could not be encrypted. */
  encryptionFailed: (): Error => new Error('Could not encrypt the backup.'),
  /** The destination already has an export. */
  exportAlreadyExists: (): Error => new Error('The export file already exists. Choose a different path.'),
  /** The export could not be decrypted. */
  decryptionFailed: (): Error =>
    new Error('Could not decrypt the export. The password is wrong or the file is damaged.'),
  /** The decrypted export is not valid JSON. */
  invalidBackupJson: (): Error => new Error('The export does not contain valid backup JSON.'),
  /** The export envelope is invalid. */
  invalidBackupFormat: (): Error => new Error('The export has an invalid backup format.'),
  /** The Hub cannot restore a Relay export. */
  relayExportForHub: (): Error => new Error('Cannot restore a Relay export in the Hub.'),
  /** The Relay cannot restore a Hub export. */
  hubExportForRelay: (): Error => new Error('Cannot restore a Hub export in the Relay.'),
  /** The export uses an unsupported format version. */
  unsupportedBackupVersion: (): Error => new Error('The export uses an unsupported backup format version.'),
  /** The export contains an invalid file set. */
  invalidExportFiles: (): Error => new Error('The export contains invalid backup files.'),
};
