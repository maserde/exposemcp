import { redirectUris } from '@exposemcp/hub/integrations/workos/workos-resources.ts';
import { NotFoundException, WorkOS } from '@workos-inc/node';
import { type DevSettings, type DevState, devAddresses, PERSON_EMAIL, saveState } from './settings.ts';

const TEST_KEY_PREFIX = 'sk_test_';

export interface WorkOsSettings {
  clientId: string;
  authkitUrl: string;
  apiKey: string;
}

/** Returns complete settings of a WorkOS test environment. A production key is refused, because users are deleted. */
export function workOsSettings(settings: DevSettings): WorkOsSettings {
  const { DEV_WORKOS_CLIENT_ID: clientId, DEV_WORKOS_AUTHKIT_URL: authkitUrl, DEV_WORKOS_API_KEY: apiKey } = settings;
  if (!clientId || !authkitUrl || !apiKey) {
    throw new Error(
      'For WorkOS, set DEV_WORKOS_CLIENT_ID, DEV_WORKOS_AUTHKIT_URL and DEV_WORKOS_API_KEY in the .env file.',
    );
  }

  if (!apiKey.startsWith(TEST_KEY_PREFIX)) {
    throw new Error(`DEV_WORKOS_API_KEY must start with ${TEST_KEY_PREFIX}. Never use a production environment here.`);
  }

  return { clientId, authkitUrl, apiKey };
}

/** Creates the redirect address and the test users that are missing, and remembers only those. */
export async function prepareWorkOs(settings: DevSettings, state: DevState): Promise<void> {
  const { apiKey } = workOsSettings(settings);
  const workos = new WorkOS(apiKey);

  const redirects = redirectUris(async () => workos);
  const callback = `${devAddresses(settings.DEV_DOMAIN).hubUrl}/auth/callback`;
  if (!(await redirects.find(callback))) {
    state.workosRedirectId = await redirects.create(callback);
    saveState(state);
  }

  for (const email of [settings.DEV_OWNER_EMAIL, PERSON_EMAIL]) {
    const { data } = await workos.userManagement.listUsers({ email });
    if (data.length > 0) {
      console.log(
        `WorkOS already has the user ${email}. It keeps its own way to log in, and "make clean" keeps the user.`,
      );
      continue;
    }

    const user = await workos.userManagement.createUser({
      email,
      password: settings.DEV_USER_PASSWORD,
      emailVerified: true,
    });
    state.workosUserIds.push(user.id);
    saveState(state);
  }
}

/** Deletes the users and the redirect address that this script created. */
export async function cleanWorkOs(settings: DevSettings, state: DevState): Promise<void> {
  const createdNothing = state.workosUserIds.length === 0 && !state.workosRedirectId;
  if (createdNothing) {
    return;
  }

  const workos = new WorkOS(workOsSettings(settings).apiKey);
  for (const id of [...state.workosUserIds]) {
    try {
      await workos.userManagement.deleteUser(id);
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        throw error;
      }
    }
    state.workosUserIds = state.workosUserIds.filter((saved) => saved !== id);
    saveState(state);
  }

  if (state.workosRedirectId) {
    await redirectUris(async () => workos).delete(state.workosRedirectId);
    delete state.workosRedirectId;
    saveState(state);
  }
}
