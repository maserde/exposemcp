import { type Client, createClient } from '@exposemcp/console/api/generated/client/index.ts';
import { deleteApiV1Session, getApiV1Session } from '@exposemcp/console/api/generated/sdk.gen.ts';
import type { GetApiV1SessionResponses } from '@exposemcp/console/api/generated/types.gen.ts';

export type Session = GetApiV1SessionResponses[200];
export type SessionState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'failed'; message: string }
  | { status: 'signed-in'; session: Session };

const NO_ANSWER = 'The Hub did not answer. Check your connection and try again.';

/** Creates the client for the API of one Hub. */
export const hubClient = (hubUrl: string): Client => createClient({ baseUrl: hubUrl });

/** Asks the Hub who is signed in. Only 401 means nobody, because another error can go away. */
export async function readSession(client: Client): Promise<SessionState> {
  const { data, error, response } = await getApiV1Session({ client });
  if (data) {
    return { status: 'signed-in', session: data };
  }
  if (response?.status === 401) {
    return { status: 'signed-out' };
  }

  return { status: 'failed', message: (error && 'detail' in error && error.detail) || NO_ANSWER };
}

/** Ends the session in the Hub. Returns where the login provider ends its own session, or null after an error. */
export async function endSession(client: Client): Promise<string | null> {
  const { data } = await deleteApiV1Session({ client });

  return data?.logoutUrl ?? null;
}
