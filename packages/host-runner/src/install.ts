import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { ApprovalStore } from './approvals.ts';
import { removeRules } from './firewall.ts';
import { nodeRelease } from './node-release.ts';
import { createSeparateUser, deleteSeparateUser, findUser, SEPARATE_USER } from './os-user.ts';
import type { RunnerPaths } from './paths.ts';
import { unshareFolder } from './shared-folder.ts';
import { startService, stopService } from './system-service.ts';

const exec = promisify(execFile);

/** Installs or updates the protected copy and its service (BE-33). Approvals and the pairing stay. */
export async function install(paths: RunnerPaths, bundle: string, report: (step: string) => void): Promise<void> {
  // Read it once at the start, so a change of the npm folder during the installation has no effect.
  const code = await readFile(bundle);
  await createProtectedFolder(paths.base);
  await mkdir(join(paths.base, 'bin'), { recursive: true, mode: 0o755 });
  await mkdir(paths.homes, { recursive: true, mode: 0o755 });
  await mkdir(paths.data, { recursive: true, mode: 0o700 });
  report('Downloading Node.js');
  const nextNode = await downloadNode(paths);
  report(`Creating the user ${SEPARATE_USER}`);
  await createSeparateUser();
  report('Starting the service');
  await stopService();
  await rm(paths.node, { recursive: true, force: true });
  await rename(nextNode, paths.node);
  await writeFile(`${paths.code}.next`, code, { mode: 0o644 });
  await rename(`${paths.code}.next`, paths.code);
  await writeFile(paths.program, `#!/bin/sh\nexec ${paths.node}/bin/node ${paths.code} "$@"\n`, { mode: 0o755 });
  await chmod(paths.program, 0o755);
  await startService(paths);
}

/** Removes everything: the service, shared folder rights, the firewall rules, the separate user, approvals, logs and homes. */
export async function uninstall(paths: RunnerPaths): Promise<void> {
  await stopService();
  const user = await findUser(SEPARATE_USER);
  if (user) {
    for (const { folders } of Object.values(await new ApprovalStore(paths.approvals).all())) {
      for (const folder of folders) {
        await unshareFolder(folder, user, []);
      }
    }
    await removeRules(user.uid);
  }
  await deleteSeparateUser();
  await rm(paths.base, { recursive: true, force: true });
}

/** Every folder on the way must belong to root, or somebody else could replace the protected copy. */
export async function createProtectedFolder(base: string): Promise<void> {
  const parent = dirname(base);
  if (parent !== base) {
    await createProtectedFolder(parent);
  }
  await mkdir(base, { mode: 0o755 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST' && error.code !== 'EISDIR') {
      throw error;
    }
  });
  const { uid, mode } = await lstat(base).then((stats) => {
    if (!stats.isDirectory()) {
      throw new Error(`${base} is not a normal folder.`);
    }
    return stats;
  });
  if (uid !== 0 || mode & 0o022) {
    throw new Error(`${base} can be changed without admin rights, so the installation would not be safe.`);
  }
}

async function downloadNode(paths: RunnerPaths): Promise<string> {
  const { url, checksum, folder } = nodeRelease();
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) {
    throw new Error(`Could not download Node.js: ${url} answered with status ${response.status}.`);
  }
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(archive).digest('hex') !== checksum) {
    throw new Error('The downloaded Node.js has a wrong checksum. Nothing was changed.');
  }
  const next = join(paths.base, 'node.next');
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { mode: 0o700 });
  const file = join(next, 'node.tar.gz');
  await writeFile(file, archive);
  await exec('/usr/bin/tar', ['-xzf', file, '-C', next, '--no-same-owner']);
  const target = join(paths.base, 'node.ready');
  await rm(target, { recursive: true, force: true });
  await rename(join(next, folder), target);
  await rm(next, { recursive: true, force: true });
  return target;
}
