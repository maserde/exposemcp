import type { DevContainers } from './containers.ts';
import { type DevSettings, devAddresses, PERSON_EMAIL } from './settings.ts';

const REALM = 'exposemcp-dev';
export const KEYCLOAK_CLIENT_ID = 'hub';

// kcadm.sh saves its login in a file, so it gets one outside the data of Keycloak.
const CREATE_REALM = `cd /opt/keycloak/bin
until ./kcadm.sh config credentials --config /tmp/kcadm --server http://localhost:8080 --realm master \\
  --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 40 ] || { echo "Keycloak did not start in time." >&2; exit 1; }
  sleep 1
done
./kcadm.sh get realms/${REALM} --config /tmp/kcadm >/dev/null 2>&1 || ./kcadm.sh create realms --config /tmp/kcadm -f -`;

interface RealmUser {
  username: string;
  email: string;
  emailVerified: boolean;
  enabled: boolean;
  firstName: string;
  lastName: string;
  credentials: { type: 'password'; value: string; temporary: boolean }[];
  realmRoles: string[];
}

interface RealmClient {
  clientId: string;
  protocol: string;
  publicClient: boolean;
  secret: string;
  standardFlowEnabled: boolean;
  directAccessGrantsEnabled: boolean;
  redirectUris: string[];
  attributes: Record<string, string>;
}

export interface KeycloakRealmInput {
  realm: string;
  enabled: boolean;
  sslRequired: string;
  registrationAllowed: boolean;
  bruteForceProtected: boolean;
  users: RealmUser[];
  clients: RealmClient[];
}

/** Returns the issuer that the Hub uses for the test realm. */
export function keycloakIssuer(settings: DevSettings): string {
  return `${devAddresses(settings.DEV_DOMAIN).keycloakUrl}/realms/${REALM}`;
}

/** Describes one user with a verified email and the shared test password. */
function realmUser(username: string, email: string, password: string): RealmUser {
  return {
    username,
    email,
    emailVerified: true,
    enabled: true,
    firstName: username,
    lastName: 'Test',
    credentials: [{ type: 'password', value: password, temporary: false }],
    realmRoles: [`default-roles-${REALM}`],
  };
}

/** Describes the realm with the client of the Hub, its owner and one person that the Hub does not know. */
export function realmInput(settings: DevSettings): KeycloakRealmInput {
  const { hubUrl } = devAddresses(settings.DEV_DOMAIN);

  return {
    realm: REALM,
    enabled: true,
    sslRequired: 'external',
    registrationAllowed: false,
    bruteForceProtected: true,
    users: [
      realmUser('owner', settings.DEV_OWNER_EMAIL, settings.DEV_USER_PASSWORD),
      realmUser('person', PERSON_EMAIL, settings.DEV_USER_PASSWORD),
    ],
    clients: [
      {
        clientId: KEYCLOAK_CLIENT_ID,
        protocol: 'openid-connect',
        publicClient: false,
        secret: settings.DEV_KEYCLOAK_CLIENT_SECRET,
        standardFlowEnabled: true,
        directAccessGrantsEnabled: false,
        redirectUris: [`${hubUrl}/auth/callback`],
        attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': hubUrl },
      },
    ],
  };
}

/** Starts Keycloak with its tunnel, and creates the realm when it is missing. */
export async function startKeycloak(containers: DevContainers, settings: DevSettings): Promise<void> {
  await containers.compose(['up', '--detach', 'keycloak', 'keycloak-tunnel']);
  await containers.compose(['exec', '--no-TTY', 'keycloak', 'sh', '-c', CREATE_REALM], {
    input: JSON.stringify(realmInput(settings)),
  });
}
