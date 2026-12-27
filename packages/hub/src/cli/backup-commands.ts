import { composeRestoreCommands, exportHub, restoreHub } from '@exposemcp/hub/setup/hub-backup.ts';
import { BACKUP_IDENTITY_WARNING, BACKUP_SECRET_WARNING, readBackupPassword } from '@exposemcp/shared';
import { cliErrors } from './cli-errors.ts';
import type { CommandInput, CommandResult } from './command.ts';
import { type Command, required } from './command.ts';

interface BackupExportResult {
  file: string;
  copy: string;
  restore: string;
  warning: string;
}

interface BackupRestoreResult {
  status: string;
  saved: string | null;
  warning: string;
}

const RESTORED_ACCESS_WARNING =
  'Access that you removed after this backup is active again. Check "hub clients list" and "hub keys list".';

export const backupCommands: Record<string, Command> = {
  'backup export': {
    input: { maxArgs: 0, options: [] },
    usage: '',
    help: 'Export the database and keys to one encrypted file',
    run: async ({ args, paths }: CommandInput): Promise<CommandResult<BackupExportResult>> => {
      if (args.length) {
        throw cliErrors.invalidBackupExportUsage();
      }
      const file = await exportHub(paths, await readBackupPassword(true));
      const copy = `docker compose cp 'hub:${file.replaceAll("'", "'\\''")}' .`;
      const restore = composeRestoreCommands('.age');
      return {
        data: { file, copy, restore, warning: BACKUP_SECRET_WARNING },
        text: `Exported to ${file}\n${copy}\n${BACKUP_SECRET_WARNING}\nOn the new Hub, run (replace <file> with your local export):\n${restore}`,
      };
    },
  },
  'backup restore': {
    input: { maxArgs: 1, options: ['replace'] },
    usage: '<file> [--replace]',
    help: 'Restore a Hub export or database backup while the Hub is stopped',
    run: async ({ args, options, paths }: CommandInput): Promise<CommandResult<BackupRestoreResult>> => {
      if (args.length > 1) {
        throw cliErrors.invalidBackupRestoreUsage();
      }
      const file = required(args[0], 'the backup file');
      const saved = await restoreHub(paths, file, options.replace ?? false);
      const warning = `${BACKUP_IDENTITY_WARNING}\n${RESTORED_ACCESS_WARNING}`;
      return {
        data: { status: 'restored', saved, warning },
        text: `Restored the Hub.${saved ? ` Old files: ${saved}` : ''}\n${warning}`,
      };
    },
  },
};
