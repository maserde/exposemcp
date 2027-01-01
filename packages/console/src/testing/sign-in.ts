import { type Client, createClient } from '@exposemcp/console/api/generated/client/index.ts';
import type { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';

export type TestHub = Awaited<ReturnType<typeof startTestHub>>;
const SECOND_MS = 1000;

/** Signs in as a person and returns the API client of their browser. */
export async function signIn(hub: TestHub, name: string, authenticatedAt: number = Date.now()): Promise<Client> {
  hub.workos.state.user = { id: `user_${name}`, email: `${name}@example.com`, email_verified: true };
  // The Hub refuses a login from before the person was added to the list.
  hub.workos.state.authTime = Math.floor(authenticatedAt / SECOND_MS);
  const { cookies } = await hub.logIn();
  const cookie = cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');

  return createClient({ baseUrl: hub.url, headers: { cookie, origin: hub.url } });
}
