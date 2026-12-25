import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { promisify } from 'node:util';
import type { OsUser } from './os-user.ts';

const exec = promisify(execFile);
const isMac = process.platform === 'darwin';
const HOMES = isMac ? '/Users' : '/home';
/** macOS does not let a service read these folders in a home folder, whatever their rights are (BE-49). */
const MAC_PROTECTED = ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'];

const MAC_RIGHTS =
  'read,write,append,execute,delete,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,file_inherit,directory_inherit';

type SharingUser = Pick<OsUser, 'name' | 'uid' | 'gid'>;

/** Returns the real path of a folder that can be shared, or throws with the reason. */
export async function checkFolder(folder: string, homes = HOMES): Promise<string> {
  const path = await realpath(folder).catch((cause: unknown) => {
    throw new Error(`The folder ${folder} does not exist.`, { cause });
  });
  if (!(await stat(path)).isDirectory()) {
    throw new Error(`${path} is not a folder.`);
  }
  const [home, first] = relative(homes, path).split('/');
  if (!home || home === '..' || !first) {
    throw new Error(`${path} cannot be shared. Choose a folder inside a home folder, such as ${homes}/me/projects.`);
  }
  if (first.startsWith('.')) {
    throw new Error(`${path} cannot be shared, because hidden folders often contain secrets.`);
  }
  if (isMac && MAC_PROTECTED.includes(first)) {
    throw new Error(`${path} cannot be shared, because macOS protects the folder "${first}". Use another folder.`);
  }
  return path;
}

/** The folders between the home folders and the shared folder. The separate user may pass through them, but not list them. */
function parents(folder: string, homes: string): string[] {
  const result: string[] = [];
  for (let path = dirname(folder); path !== homes; path = dirname(path)) {
    result.push(path);
  }
  return result;
}

export async function shareFolder(folder: string, user: SharingUser, homes = HOMES): Promise<void> {
  for (const parent of parents(folder, homes)) {
    await changeRights(parent, isMac ? ['+a', `user:${user.name} allow search`] : ['-m', `u:${user.name}:x`]);
  }
  // The MCP owns the files that it creates. The second right lets the owner of the folder change them too.
  const { stdout } = await exec('/usr/bin/id', ['-un', String((await stat(folder)).uid)]);
  for (const name of [user.name, stdout.trim()]) {
    await changeRights(
      folder,
      isMac ? ['-R', '+a', `user:${name} allow ${MAC_RIGHTS}`] : ['-R', '-m', `u:${name}:rwX,d:u:${name}:rwX`],
    );
  }
}

/** The right of the folder's owner stays. `stillShared` are the folders of other approvals. Their rights stay. */
export async function unshareFolder(
  folder: string,
  user: SharingUser,
  stillShared: string[],
  homes = HOMES,
): Promise<void> {
  if (!(await stat(folder).catch(() => null))) {
    return;
  }
  const needed = new Set(stillShared.flatMap((other) => [other, ...parents(other, homes)]));
  if (!needed.has(folder)) {
    const removals = isMac
      ? ['', 'inherited '].map((kind) => ['-R', '-a', `user:${user.name} ${kind}allow ${MAC_RIGHTS}`])
      : [['-R', '-x', `u:${user.name},d:u:${user.name}`]];
    for (const args of removals) {
      // Only its owner can change a file, so the user does it for the files that its MCPs created. It must go first,
      // because it needs its rights to reach them.
      await changeRights(folder, args, user);
      await changeRights(folder, args);
    }
  }
  for (const parent of parents(folder, homes)) {
    if (!needed.has(parent)) {
      await changeRights(parent, isMac ? ['-a', `user:${user.name} allow search`] : ['-x', `u:${user.name}`]);
    }
  }
}

/**
 * Runs as the owner of the folder or as the given user, not as root. A link to a system file inside the folder can then never give access
 * to that file.
 */
async function changeRights(path: string, args: string[], as?: SharingUser): Promise<void> {
  const owner = await stat(path);
  if (owner.uid === 0) {
    throw new Error(`${path} belongs to the system and cannot be shared.`);
  }
  const { uid, gid } = as ?? owner;
  const identity = process.getuid?.() === 0 ? { uid, gid } : {};
  await exec(isMac ? '/bin/chmod' : '/usr/bin/setfacl', [...args, path], {
    ...identity,
    cwd: '/',
    maxBuffer: 1e7,
  }).catch((error: { stderr?: string }) => {
    // Files of other users stay as they are. Removing a right that is not there is fine.
    if (!args.includes('-a') && !args.includes('-x') && !args.includes('-R')) {
      throw new Error(`Could not change the rights of ${path}: ${error.stderr ?? ''}`.trim(), { cause: error });
    }
  });
}
