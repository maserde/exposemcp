import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { z } from 'zod';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** The same folders as "make dev-hub" and "make dev-relay", so "make hub" and "make relay" also work with this setup. */
export const HUB_FOLDER = join(ROOT, 'data/hub');
export const RELAY_FOLDER = join(ROOT, 'data/relay');
const STATE_FOLDER = join(ROOT, 'data/dev');
const SETTINGS_FILE = join(ROOT, '.env');
export const STATE_FILE = join(STATE_FOLDER, 'state.json');

const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_FOLDER_MODE = 0o700;
const PASSWORD_BYTES = 24;

/** "make setup" saves these in .env when they are empty. Keycloak has a public login page, so no password is fixed. */
const CREATED_CREDENTIALS = {
  DEV_USER_PASSWORD: createPassword,
  DEV_KEYCLOAK_ADMIN_USERNAME: (): string => 'admin',
  DEV_KEYCLOAK_ADMIN_PASSWORD: createPassword,
  DEV_KEYCLOAK_CLIENT_SECRET: createPassword,
  DEV_POSTGRES_USERNAME: (): string => 'postgres',
  DEV_POSTGRES_PASSWORD: createPassword,
};

/** The test MCPs of the Relay. */
export const MCP_NAMES = ['dev-one', 'dev-two'];

/** The test person that the Hub does not know at first. The domain is reserved, so nobody receives email. */
export const PERSON_EMAIL = 'person@example.com';

const optionalText = z
  .string()
  .optional()
  .transform((value) => value || undefined);

// Only characters that need no escaping in .env, in Compose and in the address of a database.
const username = z.string().regex(/^[\w-]+$/, 'Use only letters, digits, "-" and "_"');
const secret = z
  .string()
  .regex(/^[\w-]{16,}$/, 'Leave it empty for "make setup", or use 16 or more of: letters, digits, "-", "_"');

const settingsSchema = z.object({
  DEV_DOMAIN: z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'Enter a domain such as example.com'),
  DEV_OWNER_EMAIL: z.email(),
  DEV_CLOUDFLARE_API_TOKEN: z.string().min(1, 'Enter the Cloudflare API token'),
  DEV_USER_PASSWORD: secret,
  DEV_KEYCLOAK_ADMIN_USERNAME: username,
  DEV_KEYCLOAK_ADMIN_PASSWORD: secret,
  DEV_KEYCLOAK_CLIENT_SECRET: secret,
  DEV_POSTGRES_USERNAME: username,
  DEV_POSTGRES_PASSWORD: secret,
  DEV_WORKOS_CLIENT_ID: optionalText,
  DEV_WORKOS_AUTHKIT_URL: optionalText,
  DEV_WORKOS_API_KEY: optionalText,
});

export type DevSettings = z.infer<typeof settingsSchema>;

const tunnelSchema = z.object({ id: z.string(), token: z.string() });

const stateSchema = z.object({
  keycloakTunnel: tunnelSchema.optional(),
  hubTunnelName: z.string().optional(),
  workosUserIds: z.array(z.string()).default([]),
  workosRedirectId: z.string().optional(),
});

/** What the script created. "make clean" deletes exactly this, so every new resource is saved at once. */
export type DevState = z.infer<typeof stateSchema>;

export interface DevAddresses {
  hubHost: string;
  hubUrl: string;
  keycloakHost: string;
  keycloakUrl: string;
  mcpHosts: string[];
}

/** Returns the fixed public addresses under the domain. */
export function devAddresses(domain: string): DevAddresses {
  const hubHost = `dev-hub.${domain}`;
  const keycloakHost = `dev-auth.${domain}`;

  return {
    hubHost,
    hubUrl: `https://${hubHost}`,
    keycloakHost,
    keycloakUrl: `https://${keycloakHost}`,
    // The Hub gives an MCP this name when "mcps expose" gets no other one.
    mcpHosts: MCP_NAMES.map((name) => `mcp-${name}.${domain}`),
  };
}

/** Checks the text of the settings file and names each wrong setting, without its value. */
export function parseSettings(text: string): DevSettings {
  const parsed = settingsSchema.safeParse(parseEnv(text));
  if (!parsed.success) {
    const problems = parsed.error.issues.map(({ path, message }) => `  ${path.join('.')}: ${message}`);
    throw new Error(`Correct these settings in the .env file:\n${problems.join('\n')}`);
  }

  return parsed.data;
}

/** Reads the text of the .env file of the repository. */
function readSettingsFile(): string {
  if (!existsSync(SETTINGS_FILE)) {
    throw new Error('There is no .env file. Run "cp .env.example .env && chmod 600 .env" and fill it in.');
  }

  return readFileSync(SETTINGS_FILE, 'utf8');
}

/** Reads the settings from the .env file. */
export function readSettings(): DevSettings {
  return parseSettings(readSettingsFile());
}

/** Creates a password that is safe on a public login page. */
function createPassword(): string {
  return randomBytes(PASSWORD_BYTES).toString('base64url');
}

/** Returns the settings text with a value for each empty or missing credential. Other lines stay the same. */
export function fillCredentials(text: string): string {
  const values = parseEnv(text);
  let filled = text;
  for (const [name, create] of Object.entries(CREATED_CREDENTIALS)) {
    if (values[name]) {
      continue;
    }

    const line = `${name}=${create()}`;
    const emptyLine = new RegExp(`^${name}=.*$`, 'm');
    filled = emptyLine.test(filled) ? filled.replace(emptyLine, line) : `${filled.trimEnd()}\n${line}\n`;
  }

  return filled;
}

/** Checks the settings, and saves the missing credentials in the .env file. */
export function prepareSettings(): DevSettings {
  const text = readSettingsFile();
  const filled = fillCredentials(text);
  const settings = parseSettings(filled);
  if (filled !== text) {
    writeFileSync(SETTINGS_FILE, filled);
    console.log('Saved the missing credentials in the .env file.');
  }

  return settings;
}

/** Refuses folders with other data, because "make clean" deletes them later. */
export function requireEmptyFolders(folders: string[]): void {
  const used = folders.filter((folder) => existsSync(folder) && readdirSync(folder).length > 0);
  if (used.length > 0) {
    throw new Error(`These folders have data that "make setup" did not create:
${used.map((folder) => `  ${folder}`).join('\n')}
Move or delete them, then try again.`);
  }
}

/** Reads what "make setup" created. */
export function readState(): DevState {
  if (!existsSync(STATE_FILE)) {
    throw new Error('Run "make setup" first.');
  }

  return stateSchema.parse(JSON.parse(readFileSync(STATE_FILE, 'utf8')));
}

/** Continues an earlier setup, or starts a new one. */
export function readOrCreateState(): DevState {
  if (existsSync(STATE_FILE)) {
    return readState();
  }

  requireEmptyFolders([HUB_FOLDER, RELAY_FOLDER]);
  const state: DevState = { workosUserIds: [] };
  saveState(state);

  return state;
}

/** Saves the state, readable only by this user. */
export function saveState(state: DevState): void {
  mkdirSync(STATE_FOLDER, { recursive: true, mode: PRIVATE_FOLDER_MODE });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: PRIVATE_FILE_MODE });
}
