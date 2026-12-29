import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { realmInput } from './keycloak.ts';
import { fillCredentials, parseSettings, requireEmptyFolders } from './settings.ts';
import { workOsSettings } from './workos.ts';

const BASE = 'DEV_DOMAIN=example.com\nDEV_OWNER_EMAIL=owner@example.com\nDEV_CLOUDFLARE_API_TOKEN=cf-secret\n';

const SECRET = 'a-long-test-secret';

const REQUIRED = `${BASE}DEV_USER_PASSWORD=${SECRET}
DEV_KEYCLOAK_ADMIN_USERNAME=admin
DEV_KEYCLOAK_ADMIN_PASSWORD=${SECRET}
DEV_KEYCLOAK_CLIENT_SECRET=${SECRET}
DEV_POSTGRES_USERNAME=postgres
DEV_POSTGRES_PASSWORD=${SECRET}
`;

const WORKOS = 'DEV_WORKOS_CLIENT_ID=client_1\nDEV_WORKOS_AUTHKIT_URL=https://a.authkit.app\n';

test('names each wrong setting without showing its value', () => {
  const wrong = 'DEV_DOMAIN=https://example.com\nDEV_OWNER_EMAIL=nobody\nDEV_CLOUDFLARE_API_TOKEN=\n';

  assert.throws(
    () => parseSettings(wrong),
    ({ message }: Error) => {
      assert.match(message, /DEV_DOMAIN: /);
      assert.match(message, /DEV_OWNER_EMAIL: /);
      assert.match(message, /DEV_CLOUDFLARE_API_TOKEN: /);
      assert.doesNotMatch(message, /nobody/);
      return true;
    },
  );
});

test('the example file has every setting, and WorkOS may stay empty', () => {
  const example = readFileSync(new URL('../../.env.example', import.meta.url), 'utf8');

  const settings = parseSettings(`${example}\n${REQUIRED}`);

  assert.deepEqual(Object.keys(parseEnv(example)).sort(), Object.keys(settings).sort());
  assert.equal(settings.DEV_WORKOS_API_KEY, undefined);
});

test('refuses a production key of WorkOS, because the clean-up deletes users', () => {
  const settings = parseSettings(`${REQUIRED}${WORKOS}DEV_WORKOS_API_KEY=sk_live_1`);

  assert.throws(() => workOsSettings(settings), /must start with sk_test_/);
});

test('accepts a test key of WorkOS', () => {
  const settings = parseSettings(`${REQUIRED}${WORKOS}DEV_WORKOS_API_KEY=sk_test_1`);

  assert.deepEqual(workOsSettings(settings), {
    clientId: 'client_1',
    authkitUrl: 'https://a.authkit.app',
    apiKey: 'sk_test_1',
  });
});

test('the realm sends people only to the development Hub and allows no sign-up', () => {
  const realm = realmInput(parseSettings(REQUIRED));

  assert.equal(realm.registrationAllowed, false);
  assert.deepEqual(realm.clients[0]?.redirectUris, ['https://dev-hub.example.com/auth/callback']);
  assert.deepEqual(
    realm.users.map(({ username, email }) => [username, email]),
    [
      ['owner', 'owner@example.com'],
      ['person', 'person@example.com'],
    ],
  );
});

test('refuses a folder with other data, because the clean-up deletes it', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'exposemcp-dev-'));
  t.after(() => rmSync(root, { recursive: true }));
  const [missing, empty, used] = ['missing', 'empty', 'used'].map((name) => join(root, name)) as [
    string,
    string,
    string,
  ];
  mkdirSync(empty);
  mkdirSync(used);
  writeFileSync(join(used, 'hub.sqlite'), '');

  assert.doesNotThrow(() => requireEmptyFolders([missing, empty]));
  assert.throws(
    () => requireEmptyFolders([empty, used]),
    ({ message }: Error) => message.includes(used) && !message.includes(empty),
  );
});

test('the tunnels use the same cloudflared version as the Hub image', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const version = /cloudflare\/cloudflared:([\d.]+)/;

  assert.equal(read('compose.yml').match(version)?.[1], read('../../Dockerfile').match(version)?.[1]);
});

test('fills only empty and missing credentials, and keeps every other line', () => {
  const text = `# My notes\n${BASE}DEV_USER_PASSWORD=${SECRET}\nDEV_KEYCLOAK_ADMIN_PASSWORD=\nOTHER=1\n`;

  const filled = fillCredentials(text);

  const values = parseEnv(filled);
  assert.ok(filled.startsWith(`# My notes\n${BASE}DEV_USER_PASSWORD=${SECRET}\nDEV_KEYCLOAK_ADMIN_PASSWORD=`));
  assert.equal(values.OTHER, '1');
  assert.match(values.DEV_KEYCLOAK_ADMIN_PASSWORD ?? '', /^[\w-]{32}$/);
  assert.match(values.DEV_KEYCLOAK_CLIENT_SECRET ?? '', /^[\w-]{32}$/);
  assert.match(values.DEV_POSTGRES_PASSWORD ?? '', /^[\w-]{32}$/);
  assert.equal(values.DEV_KEYCLOAK_ADMIN_USERNAME, 'admin');
  assert.equal(values.DEV_POSTGRES_USERNAME, 'postgres');
  assert.notEqual(values.DEV_KEYCLOAK_ADMIN_PASSWORD, values.DEV_POSTGRES_PASSWORD);
  assert.equal(fillCredentials(filled), filled);
});

test('refuses a short password, because the login page of Keycloak is public', () => {
  const short = REQUIRED.replace(`DEV_KEYCLOAK_ADMIN_PASSWORD=${SECRET}`, 'DEV_KEYCLOAK_ADMIN_PASSWORD=short');

  assert.throws(() => parseSettings(short), /DEV_KEYCLOAK_ADMIN_PASSWORD: /);
});

test('the database tests use the same PostgreSQL here and on GitHub', () => {
  const image = /image: (postgres:\S+)/;
  const [compose, workflow] = ['./compose.yml', '../../.github/workflows/check.yml'].map(
    (path) => readFileSync(new URL(path, import.meta.url), 'utf8').match(image)?.[1],
  );

  assert.ok(compose);
  assert.equal(compose, workflow);
});
