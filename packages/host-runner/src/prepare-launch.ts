import { chown, mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { HostLaunch } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { type ApprovalStore, allowedPorts, type RequestStore, toProgram } from './approvals.ts';
import type { Firewall } from './firewall.ts';
import type { ProcessSettings } from './host-process.ts';
import { findUser, SEPARATE_USER } from './os-user.ts';
import type { RunnerPaths } from './paths.ts';

export interface PrepareOptions {
  paths: RunnerPaths;
  approvals: Pick<ApprovalStore, 'all'>;
  requests: Pick<RequestStore, 'save'>;
  firewall: Pick<Firewall, 'ensure'>;
  logger: Logger;
  findUser?: typeof findUser;
}

/** Checks every start against the approvals of the owner. It does not trust the Relay (BE-37). */
export function createPrepare({
  paths,
  approvals,
  requests,
  firewall,
  logger,
  findUser: find = findUser,
}: PrepareOptions) {
  return async (launch: HostLaunch): Promise<ProcessSettings> => {
    const { mcp, command, args, env } = launch;
    const file = programFile(command, paths);
    const program = toProgram(launch);
    // Also for an approved program, or the owner would see an older request that nobody wants to start any more.
    const isNew = await requests.save(mcp, program);
    const all = await approvals.all();
    const approval = Object.hasOwn(all, mcp) ? all[mcp] : undefined;
    if (approval?.fingerprint !== program.fingerprint) {
      // The Relay tries again regularly. One line for each program is enough.
      if (isNew) {
        logger.warn({ event: 'approval_needed', mcp, changed: approval !== undefined }, 'An MCP needs an approval');
      }
      const reason = approval ? 'has changed and needs a new approval' : 'needs an approval';
      throw new Error(`"${mcp}" ${reason} on the host. Run: sudo ${paths.program} approve ${mcp}`);
    }
    const user = await find(approval.user ?? SEPARATE_USER);
    // Root would remove every protection. The CLI refuses it too.
    if (!user || user.uid === 0) {
      throw new Error(`The user "${approval.user ?? SEPARATE_USER}" for "${mcp}" does not exist or is not allowed.`);
    }
    const { uid, gid } = user;
    if (approval.user === null) {
      await firewall.ensure(user, allowedPorts(all));
    }
    const home = approval.user === null ? await createHome(join(paths.homes, mcp), uid, gid) : user.home;
    const base = {
      HOME: home,
      USER: user.name,
      LOGNAME: user.name,
      PATH: `${paths.node}/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
      LANG: 'en_US.UTF-8',
      TMPDIR: '/tmp',
      npm_config_update_notifier: 'false',
      npm_config_fetch_retries: '0',
    };
    return { file, args, env: { ...base, ...env }, cwd: home, uid, gid };
  };
}

/** `npx` is the one of our own Node.js. A name without a path could start another program than the approved one. */
export function programFile(command: string, paths: RunnerPaths): string {
  if (command === 'npx') {
    return `${paths.node}/bin/npx`;
  }
  if (!isAbsolute(command)) {
    throw new Error(`Use "npx" or the full path of "${command}" in mcp.json, such as /usr/local/bin/${command}.`);
  }
  return command;
}

async function createHome(home: string, uid: number, gid: number): Promise<string> {
  const created = await mkdir(home, { mode: 0o700 }).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
      return false;
    },
  );
  if (created) {
    await chown(home, uid, gid);
  }
  return home;
}
