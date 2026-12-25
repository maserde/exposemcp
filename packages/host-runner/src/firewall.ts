import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { promisify } from 'node:util';
import type { Logger } from 'pino';
import type { OsUser } from './os-user.ts';

const exec = promisify(execFile);
const isMac = process.platform === 'darwin';

/** The standard macOS rules load everything below "com.apple/", so no system file has to change. */
const ANCHOR = 'com.apple/mcp-platform';
const CHAIN = 'MCP-PLATFORM';
const DNS_PORT = 53;
/** iptables is in different folders on different Linux systems. All of them belong to root. */
const env = { PATH: '/usr/sbin:/usr/bin:/sbin:/bin' };

const OPEN = 10;
const PROBE = `require('node:net').connect(+process.argv[1], '127.0.0.1')
  .on('connect', () => process.exit(${OPEN})).on('error', () => process.exit(0)).setTimeout(2000, () => process.exit(0))`;

export type SeparateUser = Pick<OsUser, 'uid' | 'gid'>;

/** Rules for pf. Only new connections are blocked, so others can still connect to a server of the user. */
export function macRules(uid: number, ports: number[]): string {
  const on = 'out quick on lo0 proto';
  return [
    `pass ${on} { tcp udp } from any to any port { ${[DNS_PORT, ...ports].join(' ')} } user ${uid}`,
    `block return ${on} tcp from any to any user ${uid} flags S/SA`,
    `block return ${on} udp from any to any user ${uid}`,
    '',
  ].join('\n');
}

/** Input for iptables-restore. It replaces the complete chain in one step. */
export function linuxRules(ports: number[]): string {
  const allowed = ['tcp', 'udp'].flatMap((protocol) =>
    [DNS_PORT, ...ports].map((port) => `-A ${CHAIN} -p ${protocol} --dport ${port} -j RETURN`),
  );
  return [
    '*filter',
    `:${CHAIN} - [0:0]`,
    ...allowed,
    `-A ${CHAIN} -m conntrack --ctstate NEW -j REJECT`,
    'COMMIT',
    '',
  ].join('\n');
}

export interface FirewallOptions {
  /** The Node.js that the separate user can start. */
  node: string;
  logger: Logger;
  load?: (uid: number, ports: number[]) => Promise<void>;
  isOpen?: (user: SeparateUser) => Promise<boolean>;
}

/**
 * Blocks connections of the separate user to programs on this machine (BE-51). Many of them have no login, because they
 * expect that only their owner can reach them.
 */
export class Firewall {
  readonly #logger: Logger;
  readonly #load: (uid: number, ports: number[]) => Promise<void>;
  readonly #isOpen: (user: SeparateUser) => Promise<boolean>;
  #loaded = '';
  #last: Promise<unknown> = Promise.resolve();

  constructor({ node, logger, load = loadRules, isOpen = (user) => canConnect(node, user) }: FirewallOptions) {
    this.#logger = logger;
    this.#load = load;
    this.#isOpen = isOpen;
  }

  /** Checks with a real connection, because other programs can change the firewall. Throws if it does not block. */
  ensure(user: SeparateUser, ports: number[]): Promise<void> {
    const result = this.#last.then(() => this.#ensure(user, ports));
    this.#last = result.catch(() => {});
    return result;
  }

  async #ensure(user: SeparateUser, ports: number[]): Promise<void> {
    const wanted = JSON.stringify([user.uid, ports]);
    if (this.#loaded === wanted && !(await this.#isOpen(user))) {
      return;
    }
    const lost = this.#loaded === wanted;
    this.#loaded = '';
    await this.#load(user.uid, ports);
    if (await this.#isOpen(user)) {
      throw new Error('The firewall does not block local ports for the separate user. Another program may control it.');
    }
    this.#loaded = wanted;
    this.#logger[lost ? 'warn' : 'info'](
      { event: 'firewall_loaded', ports, lost },
      lost ? 'The firewall rules were gone. Loaded them again' : 'Blocked local ports for the separate user',
    );
  }
}

async function loadRules(uid: number, ports: number[]): Promise<void> {
  if (isMac) {
    await run('/sbin/pfctl', ['-q', '-a', ANCHOR, '-f', '-'], macRules(uid, ports));
    // Counts this program as a user of the firewall, so it stays on when a VPN program stops using it.
    await run('/sbin/pfctl', ['-q', '-E']);
    return;
  }
  for (const command of linuxCommands()) {
    await run(`${command}-restore`, ['--noflush'], linuxRules(ports));
    const jump = ['OUTPUT', '-o', 'lo', '-m', 'owner', '--uid-owner', String(uid), '-j', CHAIN];
    // Again at the first place, because another program can add a rule before it.
    await run(command, ['-D', ...jump]).catch(() => {});
    await run(command, ['-I', ...jump]);
  }
}

/** Does nothing if there are no rules. */
export async function removeRules(uid: number): Promise<void> {
  if (isMac) {
    await run('/sbin/pfctl', ['-q', '-a', ANCHOR, '-F', 'rules']);
    return;
  }
  for (const command of linuxCommands()) {
    const jump = ['OUTPUT', '-o', 'lo', '-m', 'owner', '--uid-owner', String(uid), '-j', CHAIN];
    await run(command, ['-D', ...jump]).catch(() => {});
    await run(command, ['-F', CHAIN]).catch(() => {});
    await run(command, ['-X', CHAIN]).catch(() => {});
  }
}

const linuxCommands = () => (existsSync('/proc/net/if_inet6') ? ['iptables', 'ip6tables'] : ['iptables']);

async function run(command: string, args: string[], input = ''): Promise<void> {
  const running = exec(command, args, { env });
  running.child.stdin?.on('error', () => {}).end(input);
  await running.catch((cause: { code?: unknown; stderr?: string }) => {
    const reason = cause.code === 'ENOENT' ? 'It is not installed.' : (cause.stderr ?? '').trim();
    throw new Error(`Could not change the firewall with ${command}. ${reason}`, { cause });
  });
}

/** Connects as the separate user to a port that this program opens for the check. */
async function canConnect(node: string, { uid, gid }: SeparateUser): Promise<boolean> {
  const server = createServer((socket) => socket.destroy()).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    await exec(node, ['-e', PROBE, String(port)], { uid, gid, env: {}, cwd: '/', timeout: 10_000 });
    return false;
  } catch (cause) {
    if ((cause as { code?: unknown }).code === OPEN) {
      return true;
    }
    throw new Error('Could not check the firewall for the separate user.', { cause });
  } finally {
    server.close();
  }
}
