import { BACKUP_IDENTITY_WARNING, BACKUP_SECRET_WARNING, readBackupPassword } from '@exposemcp/shared';
import { composeRestoreCommands, exportHub, restoreHub } from '../setup/hub-backup.ts';
import { type Command, required } from './command.ts';

const RESTORED_ACCESS_WARNING =
  'Access that you removed after this backup is active again. Check "hub clients list" and "hub keys list".';

export const backupCommands: Record<string, Command> = {
  'backup export': {
    usage: '',
    help: 'Export the database and keys to one encrypted file',
    run: async ({ args, paths }) => {
      if (args.length) {
        throw new Error('Run "hub backup export" without arguments. It reads the password from the terminal or stdin.');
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
    usage: '<file> [--replace]',
    help: 'Restore a Hub export or database backup while the Hub is stopped',
    run: async ({ args, options, paths }) => {
      if (args.length > 1) {
        throw new Error(
          'Run "hub backup restore <file> [--replace]". It reads the password from the terminal or stdin.',
        );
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
