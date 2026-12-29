import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { SetupInput } from '@exposemcp/hub/setup/set-up-hub.ts';
import { z } from 'zod';

const clientId = 'hub-test';

const sessions = z.array(z.object({ id: z.string().min(1) }));

const requestTimeoutMs = 5000;

export type ClientFault = 'wrong secret' | 'standard flow disabled';

/** Obtains a fresh test administrator token, including for cleanup after a slow test. */
async function adminToken(server: string): Promise<string> {
  const body = new URLSearchParams({
    client_id: 'admin-cli',
    grant_type: 'password',
    username: process.env.TEST_KEYCLOAK_ADMIN ?? 'admin',
    password: process.env.TEST_KEYCLOAK_PASSWORD ?? 'test-only',
  });

  const response = await fetch(`${server}/realms/master/protocol/openid-connect/token`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(requestTimeoutMs),
    body,
  });

  assert.equal(response.status, 200, 'Keycloak test administrator login failed');

  return z.object({ access_token: z.string().min(1) }).parse(await response.json()).access_token;
}

/** Owns only the temporary realm created by this test. */
export class KeycloakRealm {
  private readonly name = `exposemcp-test-${randomUUID()}`;
  private readonly server: string;
  readonly password = randomUUID();
  readonly email: string;
  userId = '';
  private clientUuid = '';

  /** Selects the account used by the browser without changing the Hub owner's email. */
  constructor(email: string = 'owner@example.com') {
    const server = process.env.TEST_KEYCLOAK_URL;
    assert.ok(server);

    this.server = server.replace(/\/$/, '');
    this.email = email;
  }

  /** Rejects unexpected responses without printing request bodies or credentials. */
  private async admin(method: string, path: string, body?: object): Promise<Response> {
    const token = await adminToken(this.server);

    const response = await fetch(`${this.server}/admin/realms${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(requestTimeoutMs),
    });

    assert.ok(response.ok, `Keycloak ${method} ${path} returned ${response.status}`);

    return response;
  }

  /** Reads the generated resource ID from the creation response. */
  private async create(path: string, body: object): Promise<string> {
    const response = await this.admin('POST', `/${this.name}/${path}`, body);
    assert.equal(response.status, 201);

    return z.uuid().parse(response.headers.get('location')?.split('/').at(-1));
  }

  /** Registers cleanup before provisioning the client and test account. */
  async setup(t: TestContext, publicUrl: string, verified: boolean, fault?: ClientFault): Promise<SetupInput> {
    const created = await this.admin('POST', '', { realm: this.name, enabled: true });
    assert.equal(created.status, 201);

    t.after(async () => {
      await this.admin('DELETE', `/${this.name}`);
    });

    const clientSecret = randomUUID();
    this.clientUuid = await this.create('clients', {
      clientId,
      secret: clientSecret,
      protocol: 'openid-connect',
      publicClient: false,
      standardFlowEnabled: fault !== 'standard flow disabled',
      redirectUris: [`${publicUrl}/auth/callback`],
      attributes: { 'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': publicUrl },
    });

    this.userId = await this.create('users', {
      username: this.email,
      email: this.email,
      firstName: 'Test',
      lastName: 'Person',
      enabled: true,
      emailVerified: verified,
      credentials: [{ type: 'password', value: this.password, temporary: false }],
    });

    return {
      publicUrl,
      ownerEmail: 'owner@example.com',
      provider: 'keycloak',
      settings: {
        issuerUrl: `${this.server}/realms/${this.name}`,
        clientId,
        clientSecret: fault === 'wrong secret' ? randomUUID() : clientSecret,
      },
    };
  }

  /** Lists only sessions belonging to this test account. */
  async sessionIds(offline: boolean): Promise<string[]> {
    const path = offline ? `offline-sessions/${this.clientUuid}` : 'sessions';
    const response = await this.admin('GET', `/${this.name}/users/${this.userId}/${path}`);

    return sessions.parse(await response.json()).map(({ id }) => id);
  }

  /** Removes one kind of session and verifies it disappeared before Hub renewal. */
  async endSessions(offline: boolean): Promise<void> {
    const ids = await this.sessionIds(offline);
    assert.ok(ids.length > 0);

    for (const id of ids) {
      await this.admin('DELETE', `/${this.name}/sessions/${encodeURIComponent(id)}?isOffline=${offline}`);
    }

    assert.deepEqual(await this.sessionIds(offline), []);
  }

  /** Changes the upstream account without touching the Hub's local grants. */
  async revoke(reason: 'disabled' | 'deleted' | 'offline session ended'): Promise<void> {
    const path = `/${this.name}/users/${this.userId}`;
    if (reason === 'disabled') {
      await this.admin('PUT', path, { enabled: false });
      return;
    }

    if (reason === 'deleted') {
      await this.admin('DELETE', path);
      return;
    }

    await this.endSessions(true);
  }
}
