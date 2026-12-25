import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { RunnerPaths } from './paths.ts';

const exec = promisify(execFile);
const isMac = process.platform === 'darwin';

const MAC_LABEL = 'dev.mcp-platform.host-runner';
const LINUX_UNIT = 'mcp-platform-host-runner.service';
export const SERVICE_FILE = isMac ? `/Library/LaunchDaemons/${MAC_LABEL}.plist` : `/etc/systemd/system/${LINUX_UNIT}`;

export function serviceDefinition(paths: RunnerPaths, platform: string = process.platform): string {
  const command = [`${paths.node}/bin/node`, paths.code, 'service'];
  if (platform === 'darwin') {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${MAC_LABEL}</string>
  <key>ProgramArguments</key><array>${command.map((part) => `<string>${part}</string>`).join('')}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ExitTimeOut</key><integer>20</integer>
</dict>
</plist>
`;
  }
  return `[Unit]
Description=MCP platform host runner
After=network.target

[Service]
ExecStart=${command.join(' ')}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
`;
}

export async function startService(paths: RunnerPaths): Promise<void> {
  await writeFile(SERVICE_FILE, serviceDefinition(paths), { mode: 0o644 });
  if (isMac) {
    await exec('/bin/launchctl', ['bootstrap', 'system', SERVICE_FILE]);
  } else {
    await exec('/usr/bin/systemctl', ['daemon-reload']);
    await exec('/usr/bin/systemctl', ['enable', '--now', LINUX_UNIT]);
  }
}

/** Does nothing if the service does not exist. */
export async function stopService(): Promise<void> {
  if (isMac) {
    // bootout returns before the service is gone, and bootstrap would then fail.
    await exec('/bin/launchctl', ['bootout', `system/${MAC_LABEL}`]).catch(() => {});
    for (let i = 0; i < 60 && (await isRunning()); i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } else {
    await exec('/usr/bin/systemctl', ['disable', '--now', LINUX_UNIT]).catch(() => {});
  }
  if (await isRunning()) {
    throw new Error('The old service did not stop. Try again in a minute.');
  }
  await rm(SERVICE_FILE, { force: true });
}

export function isRunning(): Promise<boolean> {
  const check = isMac
    ? exec('/bin/launchctl', ['print', `system/${MAC_LABEL}`])
    : exec('/usr/bin/systemctl', ['is-active', '--quiet', LINUX_UNIT]);
  return check.then(
    () => true,
    () => false,
  );
}
