import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hubPaths } from '@exposemcp/hub/paths.ts';
import { type DevSettings, type DevState, devAddresses, HUB_FOLDER, ROOT } from './settings.ts';

const COMPOSE = ['compose', '--file', join(ROOT, 'scripts/dev/compose.yml')];

interface RunOptions {
  /** Secrets go through standard input, because other programs can read the arguments of a process. */
  input?: string;
  env?: NodeJS.ProcessEnv;
  /** Returns the output instead of showing it. */
  capture?: boolean;
}

/** Runs a program and fails with its name when it does not succeed. */
export async function run(program: string, args: string[], options: RunOptions = {}): Promise<string> {
  const child = spawn(program, args, {
    cwd: ROOT,
    env: { ...process.env, ...options.env },
    stdio: [options.input === undefined ? 'inherit' : 'pipe', options.capture ? 'pipe' : 'inherit', 'inherit'],
  });
  child.stdin?.end(options.input);

  let output = '';
  child.stdout?.setEncoding('utf8').on('data', (text: string) => {
    output += text;
  });

  const { promise, resolve, reject } = Promise.withResolvers<number | null>();
  child.once('error', reject);
  child.once('close', resolve);
  const code = await promise;
  if (code !== 0) {
    throw new Error(`"${program} ${args.slice(0, 1).join(' ')}" failed with exit code ${code}. See the output above.`);
  }

  return output;
}

/** Runs Docker Compose only for the third-party services of the development setup. */
export class DevContainers {
  private readonly settings: DevSettings;
  private readonly state: DevState;

  constructor(settings: DevSettings, state: DevState) {
    this.settings = settings;
    this.state = state;
  }

  /** Runs one Compose command with the newest tokens, because the setup creates them step by step. */
  async compose(args: string[], options: Omit<RunOptions, 'env'> = {}): Promise<string> {
    const { tunnelToken } = hubPaths(HUB_FOLDER);
    const env = {
      DEV_HUB_TUNNEL_TOKEN: existsSync(tunnelToken) ? readFileSync(tunnelToken, 'utf8').trim() : '',
      DEV_KEYCLOAK_URL: devAddresses(this.settings.DEV_DOMAIN).keycloakUrl,
      DEV_KEYCLOAK_ADMIN_USERNAME: this.settings.DEV_KEYCLOAK_ADMIN_USERNAME,
      DEV_KEYCLOAK_ADMIN_PASSWORD: this.settings.DEV_KEYCLOAK_ADMIN_PASSWORD,
      DEV_KEYCLOAK_TUNNEL_TOKEN: this.state.keycloakTunnel?.token ?? '',
      DEV_POSTGRES_USERNAME: this.settings.DEV_POSTGRES_USERNAME,
      DEV_POSTGRES_PASSWORD: this.settings.DEV_POSTGRES_PASSWORD,
    };

    return run('docker', [...COMPOSE, ...args], { ...options, env });
  }
}
