import { execFile, type PromiseWithChild } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileSystemModes } from '@exposemcp/shared';
import { MAX_SERVICE_STOP_POLLS, SERVICE_STOP_POLL_INTERVAL_MS, serviceIdentifiers } from './service-constants.ts';
import { serviceErrors } from './service-errors.ts';

const exec = promisify(execFile);

interface ServiceOutput {
  stdout: string;
  stderr: string;
}

type ServiceCommand = PromiseWithChild<ServiceOutput>;

interface LoginService {
  file: string;
  /** Renders the platform-specific Relay service file from the supplied settings. */
  definition: (settings: LoginServiceSettings) => string;
  /** Starts the installed Relay service through the current user's service manager. */
  start: () => ServiceCommand | Promise<void>;
  /** Stops the current user's Relay service without removing its definition file. */
  stop: () => ServiceCommand;
  /** Queries the service manager for the Relay's current state. */
  state: () => ServiceCommand;
  /** Maps the platform's status output to a Relay service state. */
  readState: (output: string) => LoginServiceState;
}

export interface LoginServiceSettings {
  command: string[];
  /** A login service starts with a very short PATH, so programs such as npx would not be found. */
  env: Record<string, string>;
  /** Receives errors from before the log files are open. Linux uses the journal instead. */
  errorFile: string;
}

/** Escapes characters with special meaning in launchd plist text. */
const xml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Renders a launchd agent that starts at login and keeps the Relay running. */
export function launchAgent({ command, env, errorFile }: LoginServiceSettings): string {
  /** Wraps escaped text in a plist string element. */
  const string = (text: string): string => `<string>${xml(text)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(serviceIdentifiers.macLabel)}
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

/** Renders a systemd user unit that starts the Relay and restarts it after exit. */
export function systemdUnit({ command, env }: LoginServiceSettings): string {
  /** Quotes a systemd unit value and escapes characters that would otherwise be interpreted. */
  const quote = (text: string): string =>
    `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;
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
  await writeFile(service.file, service.definition(settings), { mode: fileSystemModes.ownerOnlyFileMode });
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
  for (let i = 0; !failure && i < MAX_SERVICE_STOP_POLLS && (await loginServiceState()) !== 'stopped'; i++) {
    await sleep(SERVICE_STOP_POLL_INTERVAL_MS);
  }
  if ((await loginServiceState()) !== 'stopped') {
    throw serviceErrors.relayDidNotStop(failure);
  }
  await rm(service.file, { force: true });
}

/** A service that crashes is started again after a few seconds. In between, it is "restarting". */
export type LoginServiceState = 'running' | 'restarting' | 'stopped';

/** Returns the reported Relay service state, treating a failed status command as stopped. */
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

/** Selects the Relay service manager for macOS or Linux and rejects other platforms. */
function loginService(): LoginService {
  if (process.platform === 'darwin') {
    const domain = `gui/${userInfo().uid}`;
    const file = join(homedir(), 'Library/LaunchAgents', `${serviceIdentifiers.macLabel}.plist`);
    /** Runs launchctl for the macOS Relay service and returns the command output. */
    const launchctl = (...args: string[]): ServiceCommand => exec('/bin/launchctl', args);
    return {
      file,
      definition: launchAgent,
      start: (): ServiceCommand => launchctl('bootstrap', domain, file),
      stop: (): ServiceCommand => launchctl('bootout', `${domain}/${serviceIdentifiers.macLabel}`),
      state: (): ServiceCommand => launchctl('print', `${domain}/${serviceIdentifiers.macLabel}`),
      readState: readLaunchdState,
    };
  }
  if (process.platform === 'linux') {
    /** Runs systemctl in user mode for the Linux Relay service. */
    const systemctl = (...args: string[]): ServiceCommand => exec('systemctl', ['--user', ...args]);
    return {
      file: join(homedir(), '.config/systemd/user', serviceIdentifiers.linuxUnit),
      definition: systemdUnit,
      start: async (): Promise<void> => {
        await systemctl('daemon-reload');
        await systemctl('enable', '--now', serviceIdentifiers.linuxUnit);
        // Without this, systemd starts user services only at login, and stops them at logout (BE-55).
        await exec('loginctl', ['enable-linger']).catch((cause: unknown) => {
          const { username } = userInfo();
          throw serviceErrors.lingerEnableFailed(username, cause);
        });
      },
      stop: (): ServiceCommand => systemctl('disable', '--now', serviceIdentifiers.linuxUnit),
      state: (): ServiceCommand => systemctl('show', '--property=ActiveState', '--value', serviceIdentifiers.linuxUnit),
      readState: readSystemdState,
    };
  }
  throw serviceErrors.unsupportedStartPlatform();
}
