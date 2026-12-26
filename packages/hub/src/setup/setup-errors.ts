import { httpProblemCodes } from '../http/http-constants.ts';
import { HttpProblem } from '../http/problem.ts';

export const setupErrors = {
  /** The Hub already has an encryption key. */
  encryptionKeyAlreadyExists: (): Error => new Error('The Hub still has its encryption key.'),
  /** The Hub must be stopped before restoring. */
  hubStillRunning: (): Error =>
    new Error(
      'The Hub is running. Run "docker compose stop hub", then "docker compose run --rm hub hub backup restore <file>".',
    ),
  /** The owner socket could not be checked. */
  ownerSocketCheckFailed: (cause: unknown): Error =>
    new Error('Could not verify that the Hub is stopped. Check the owner socket and try again.', { cause }),
  /** The owner socket check timed out. */
  ownerSocketCheckTimedOut: (): Error =>
    new Error('Timed out checking the owner socket. Stop the Hub before restoring.'),
  /** The backup cannot be read by the container user. */
  backupUnreadable: (commands: string): Error =>
    new Error(`The Hub cannot read the backup (EACCES). From the host, import it as the container user:\n${commands}`),
  /** A valid original encryption key is required. */
  missingBackupEncryptionKey: (): Error =>
    new Error('A valid encryption-key.json is required. Restore a Hub export if the original key is missing.'),
  /** A valid original Hub identity is required. */
  missingBackupIdentity: (): Error =>
    new Error('A valid hub-identity.json is required. Restore a Hub export if the original identity is missing.'),
  /** The supplied key could not read the backup settings. */
  backupSettingsUnreadable: (): Error =>
    new Error(
      "Cannot read the backup's encrypted settings. Use the original encryption-key.json or a Hub export containing the matching key.",
    ),
  /** The backup file format is not supported. */
  unsupportedBackupFormat: (): Error => new Error('Use a Hub export (.age) or an automatic database backup (.sqlite).'),

  /** WorkOS is not configured. */
  workosNotSetUp: (): HttpProblem =>
    new HttpProblem(
      503,
      httpProblemCodes.setupNeeded,
      'WorkOS is not set up yet. Run "hub setup" in the Hub container.',
    ),
  /** The Hub has not been set up. */
  hubNotSetUp: (): HttpProblem =>
    new HttpProblem(
      503,
      httpProblemCodes.setupNeeded,
      'The Hub is not set up yet. Run "hub setup" in the Hub container.',
    ),
  /** The public address is not configured. */
  publicAddressRequired: (): HttpProblem =>
    new HttpProblem(409, httpProblemCodes.setupNeeded, 'The Hub has no public address yet. Run "hub setup" first.'),
  /** Setup or an explicit hostname is required. */
  publicAddressOrHostnameRequired: (): HttpProblem =>
    new HttpProblem(
      409,
      httpProblemCodes.setupNeeded,
      'The Hub has no public address yet. Run "hub setup" first, or give a hostname.',
    ),
};
