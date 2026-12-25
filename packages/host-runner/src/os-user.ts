import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const isMac = process.platform === 'darwin';

/** MCPs run as this user, unless the owner chooses another one (BE-20). It cannot log in and has no Docker access. */
export const SEPARATE_USER = isMac ? '_mcpplatform' : 'mcp-platform';

export interface OsUser {
  name: string;
  uid: number;
  gid: number;
  home: string;
}

export async function findUser(name: string): Promise<OsUser | null> {
  if (!/^[A-Za-z_][A-Za-z0-9._-]{0,63}$/.test(name)) {
    throw new Error(`"${name}" is not a valid user name.`);
  }
  try {
    const [uid, gid] = await Promise.all([exec('/usr/bin/id', ['-u', name]), exec('/usr/bin/id', ['-g', name])]);
    return { name, uid: Number(uid.stdout), gid: Number(gid.stdout), home: await homeOf(name) };
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) {
      return null;
    }
    throw error;
  }
}

async function homeOf(name: string): Promise<string> {
  if (isMac) {
    const { stdout } = await exec('/usr/bin/dscl', ['.', '-read', `/Users/${name}`, 'NFSHomeDirectory']);
    return stdout.replace('NFSHomeDirectory:', '').trim();
  }
  const { stdout } = await exec('/usr/bin/getent', ['passwd', name]);
  return stdout.split(':')[5] ?? '/';
}

export async function createSeparateUser(): Promise<void> {
  if (await findUser(SEPARATE_USER)) {
    return;
  }
  if (!isMac) {
    await exec('/usr/sbin/useradd', [
      '--system',
      '--user-group',
      '--no-create-home',
      '--shell',
      '/usr/sbin/nologin',
      SEPARATE_USER,
    ]);
    return;
  }
  const id = String(await freeMacId());
  const [user, group] = [`/Users/${SEPARATE_USER}`, `/Groups/${SEPARATE_USER}`];
  await dscl('-create', group);
  await dscl('-create', group, 'PrimaryGroupID', id);
  await dscl('-create', user);
  for (const [key, value] of [
    ['UniqueID', id],
    ['PrimaryGroupID', id],
    ['UserShell', '/usr/bin/false'],
    ['NFSHomeDirectory', '/var/empty'],
    ['IsHidden', '1'],
  ] as const) {
    await dscl('-create', user, key, value);
  }
}

export async function deleteSeparateUser(): Promise<void> {
  const user = await findUser(SEPARATE_USER);
  if (!user) {
    return;
  }
  // A program that left its process group is still running, and Linux does not delete a user with running programs.
  await exec('/usr/bin/pkill', ['-KILL', '-U', String(user.uid)]).catch((error: { code?: unknown }) => {
    if (error.code !== 1) {
      throw error;
    }
  });
  if (isMac) {
    await dscl('-delete', `/Users/${SEPARATE_USER}`);
    await dscl('-delete', `/Groups/${SEPARATE_USER}`);
  } else {
    await exec('/usr/sbin/userdel', [SEPARATE_USER]);
  }
}

const dscl = (...args: string[]) => exec('/usr/bin/dscl', ['.', ...args]);

/** macOS uses the numbers below 500 for users that are not people. */
async function freeMacId(): Promise<number> {
  const lists = await Promise.all([dscl('-list', '/Users', 'UniqueID'), dscl('-list', '/Groups', 'PrimaryGroupID')]);
  const used = new Set(lists.flatMap(({ stdout }) => stdout.split('\n').map((line) => Number(line.split(/\s+/)[1]))));
  for (let id = 450; id < 500; id++) {
    if (!used.has(id)) {
      return id;
    }
  }
  throw new Error('There is no free number for a new system user.');
}
