import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);

const MAC_LABEL = 'dev.exposemcp.relay';
export const LINUX_UNIT = 'exposemcp-relay.service';

export interface LoginServiceSettings {
  command: string[];
  /** A login service starts with a very short PATH, so programs such as npx would not be found. */
  env: Record<string, string>;
  /** Receives errors from before the log files are open. Linux uses the journal instead. */
  errorFile: string;
}

const xml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function launchAgent({ command, env, errorFile }: LoginServiceSettings): string {
  const string = (text: string) => `<string>${xml(text)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(MAC_LABEL)}
  <key>ProgramArguments</key><array>${command.map(string).join('')}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env)
    .map(([name, value]) => `<key>${xml(name)}</key>${string(value)}`)
    .join('')}</dict>
  <key>StandardErrorPath</key>${string(errorFile)}
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
`;
}

export function systemdUnit({ command, env }: LoginServiceSettings): string {
  const quote = (text: string) => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;
  return `[Unit]
Description=ExposeMCP Relay

[Service]
ExecStart=${command.map((part) => quote(part).replaceAll('$', '$$$$')).join(' ')}
${Object.entries(env)
  .map(([name, value]) => `Environment=${quote(`${name}=${value}`)}`)
  .join('\n')}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
}

/** Starts the Relay now, and at every login (macOS) or boot (Linux), without admin rights. An older service is replaced. */
export async function startLoginService(settings: LoginServiceSettings): Promise<void> {
  const service = loginService();
  await stopLoginService();
  await mkdir(dirname(service.file), { recursive: true });
  await writeFile(service.file, service.definition(settings), { mode: 0o600 });
  await service.start();
}

/** Stops the Relay and removes the service. Linger stays on, because other services of the user can need it. */
export async function stopLoginService(): Promise<void> {
  const service = loginService();
  const failure = await service.stop().then(
    () => undefined,
    (error: unknown) => error,
  );
  // launchctl returns before the service is gone, and a new start would then fail.
  for (let i = 0; !failure && i < 60 && (await loginServiceState()) !== 'stopped'; i++) {
    await sleep(500);
  }
  if ((await loginServiceState()) !== 'stopped') {
    throw new Error('The Relay did not stop. Try again in a minute.', { cause: failure });
  }
  await rm(service.file, { force: true });
}

/** A service that crashes is started again after a few seconds. In between, it is "restarting". */
export type LoginServiceState = 'running' | 'restarting' | 'stopped';

export async function loginServiceState(): Promise<LoginServiceState> {
  const { state, readState } = loginService();
  // The command fails when there is no such service.
  return state().then(
    ({ stdout }) => readState(stdout),
    () => 'stopped',
  );
}

/** Reads the output of `launchctl print`. It exists only for a service that is not stopped. */
export function readLaunchdState(output: string): LoginServiceState {
  return /^\tstate = running$/m.test(output) ? 'running' : 'restarting';
}

/** Reads the `ActiveState` of `systemd`. After "failed", it does not try again. */
export function readSystemdState(output: string): LoginServiceState {
  const state = output.trim();
  if (state === 'active') {
    return 'running';
  }
  return state === 'inactive' || state === 'failed' ? 'stopped' : 'restarting';
}

function loginService() {
  if (process.platform === 'darwin') {
    const domain = `gui/${userInfo().uid}`;
    const file = join(homedir(), 'Library/LaunchAgents', `${MAC_LABEL}.plist`);
    const launchctl = (...args: string[]) => exec('/bin/launchctl', args);
    return {
      file,
      definition: launchAgent,
      start: () => launchctl('bootstrap', domain, file),
      stop: () => launchctl('bootout', `${domain}/${MAC_LABEL}`),
      state: () => launchctl('print', `${domain}/${MAC_LABEL}`),
      readState: readLaunchdState,
    };
  }
  if (process.platform === 'linux') {
    const systemctl = (...args: string[]) => exec('systemctl', ['--user', ...args]);
    return {
      file: join(homedir(), '.config/systemd/user', LINUX_UNIT),
      definition: systemdUnit,
      start: async () => {
        await systemctl('daemon-reload');
        await systemctl('enable', '--now', LINUX_UNIT);
        // Without this, systemd starts user services only at login, and stops them at logout (BE-55).
        await exec('loginctl', ['enable-linger']).catch((cause: unknown) => {
          const { username } = userInfo();
          throw new Error(
            `The Relay runs, but only while you are logged in. To change this: sudo loginctl enable-linger ${username}`,
            { cause },
          );
        });
      },
      stop: () => systemctl('disable', '--now', LINUX_UNIT),
      state: () => systemctl('show', '--property=ActiveState', '--value', LINUX_UNIT),
      readState: readSystemdState,
    };
  }
  throw new Error('"start" supports macOS and Linux. Use "run" on this system.');
}
