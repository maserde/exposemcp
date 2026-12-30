import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { type FakeWorkOs, startFakeWorkOs } from '@exposemcp/hub/testing/fake-workos.ts';
import { pino } from 'pino';
import { WorkOsConnection } from './workos-connection.ts';

interface LoginFixture {
  provider: WorkOsConnection;
  state: FakeWorkOs['state'];
  settings: FakeWorkOs['settings'];
  logs: string[];
}

/** Exercises the installed SDK against the fake without loading saved settings. */
async function setup(t: TestContext): Promise<LoginFixture> {
  const { api, settings, state } = await startFakeWorkOs(t);
  const integrations: Integrations = Object.create(Integrations.prototype);
  t.mock.method(integrations, 'find', async (): Promise<FakeWorkOs['settings']> => settings);

  const logs: string[] = [];
  const logger = pino(
    { level: 'debug' },
    {
      write: (line: string): void => {
        logs.push(line);
      },
    },
  );

  t.after(() => {
    assert.ok(logs.length > 0);
    assert.doesNotMatch(
      logs.join(''),
      /refresh_[12]|private-refresh|private-code|private-verifier|pending_test_token|verify-email|wrong|@|eyJ|sk_test_/i,
    );
  });

  return { provider: new WorkOsConnection(integrations, logger, api), settings, state, logs };
}

for (const freshLogin of [true, false]) {
  test(`AuthKit PKCE with freshLogin=${freshLogin}`, async (t) => {
    const { provider, logs } = await setup(t);
    const redirectUri = 'https://hub.example.com/callback';

    const { url, state, codeVerifier } = await provider.startLogin({ redirectUri, freshLogin });

    const query = new URL(url).searchParams;
    assert.equal(query.get('provider'), 'authkit');
    assert.equal(query.get('redirect_uri'), redirectUri);
    assert.equal(query.get('max_age'), freshLogin ? '0' : null);

    assert.ok(state && codeVerifier && query.get('code_challenge'));
    assert.equal(query.get('state'), state);
    assert.equal(query.get('code_challenge_method'), 'S256');

    assert.ok(!logs.join('').includes(codeVerifier));
    assert.ok(!logs.join('').includes(state));
  });
}

test('exchanges the code and verifier for the identity, refresh token and logout hint', async (t) => {
  const { provider, state } = await setup(t);
  state.authTime = 1234;
  state.user = {
    ...state.user,
    first_name: 'Test',
    last_name: 'Owner',
    profile_picture_url: 'https://example.com/photo',
  };

  const input = { code: 'private-code', codeVerifier: 'private-verifier', requestId: 'finish' };

  assert.deepEqual(await provider.finishLogin(input), {
    identity: {
      userId: 'user_owner',
      email: 'Owner@example.com',
      emailVerified: true,
      name: 'Test Owner',
      pictureUrl: 'https://example.com/photo',
      authenticatedAtMs: 1234000,
    },
    refreshToken: 'refresh_1',
    logoutHint: 'session_1',
  });

  assert.equal(state.requests[0]?.body.code_verifier, 'private-verifier');
  assert.equal(state.requests[0]?.body.code, 'private-code');

  state.authTime = -1;
  assert.equal((await provider.finishLogin(input)).identity.authenticatedAtMs, null);
});

for (const code of ['wrong', 'verify-email']) {
  test(`rejects ${code} without logging credentials`, async (t) => {
    const { provider, logs } = await setup(t);

    await assert.rejects(provider.finishLogin({ code, codeVerifier: 'private-verifier', requestId: 'finish' }), {
      status: 502,
      code: 'login_failed',
    });

    assert.match(logs.join(''), /invalid_grant|email_verification_required/);
  });
}

test('refresh tokens keep their own current account across sign-ins and rotation', async (t) => {
  const { provider, state } = await setup(t);
  const input = { code: 'private-code', codeVerifier: 'private-verifier', requestId: 'finish' };
  const owner = state.user;
  const reader = { id: 'reader', email: 'first@example.com', email_verified: true };
  state.users.push(reader);

  state.user = reader;
  const first = await provider.finishLogin(input);

  state.user = owner;
  const second = await provider.finishLogin(input);
  assert.notEqual(first.refreshToken, second.refreshToken);

  reader.email = 'second@example.com';
  state.refresh = { refreshToken: 'rotated-reader' };
  const rotated = await provider.checkLogin(first.refreshToken, 'rotate', reader.id);

  assert.equal(rotated.status, 'active');
  assert.equal(rotated.identity?.email, reader.email);
  assert.equal(rotated.refreshToken, 'rotated-reader');

  reader.email_verified = false;
  state.refresh = null;
  const current = await provider.checkLogin(rotated.refreshToken, 'again', reader.id);

  assert.equal(current.status, 'active');
  assert.equal(current.identity?.userId, reader.id);
  assert.equal(current.identity?.emailVerified, false);
});

test('returns the rotated refresh token', async (t) => {
  const { provider, state } = await setup(t);
  state.refresh = { refreshToken: 'refresh_2' };

  const renewed = await provider.checkLogin('private-refresh', 'renew');

  assert.deepEqual(renewed, {
    status: 'active',
    refreshToken: 'refresh_2',
    identity: {
      userId: 'user_owner',
      email: 'Owner@example.com',
      emailVerified: true,
      name: null,
      pictureUrl: null,
      authenticatedAtMs: null,
    },
  });

  assert.equal(state.requests[0]?.body.refresh_token, 'private-refresh');
});

test('a timeout keeps the grant and does not expose the refresh token', async (t) => {
  const { provider, logs } = await setup(t);
  assert.ok(provider instanceof WorkOsConnection);
  const { userManagement } = await provider.sdk();
  t.mock.method(userManagement, 'authenticateWithRefreshToken', async (): Promise<never> => {
    throw new DOMException('Timed out sending private-refresh', 'TimeoutError');
  });

  await assert.rejects(provider.checkLogin('private-refresh', 'renew'), {
    status: 503,
    code: 'integration_unavailable',
  });

  assert.match(logs.join(''), /TimeoutError/);
});

test('only an explicit invalid grant refuses renewal', async (t) => {
  const { provider, state, logs } = await setup(t);
  state.refresh = { status: 400, error: 'invalid_grant' };

  assert.deepEqual(await provider.checkLogin('private-refresh', 'renew'), { status: 'refused' });
  assert.match(logs.join(''), /invalid_grant/);
});

for (const failure of [
  'offline',
  'bad key',
  { status: 400, error: 'invalid_client' },
  { status: 403, error: 'invalid_grant' },
  { status: 429, error: 'invalid_grant' },
  { status: 503, error: 'invalid_grant' },
  { refreshToken: '' },
] as const) {
  test(`keeps the grant on ${JSON.stringify(failure)}`, async (t) => {
    const { provider, settings, state, logs } = await setup(t);
    if (failure === 'bad key') {
      settings.apiKey = 'sk_test_wrong';
      state.refresh = { refreshToken: 'refresh_2' };
    } else {
      state.refresh = failure;
    }

    await assert.rejects(provider.checkLogin('private-refresh', 'renew'), {
      status: 503,
      code: 'integration_unavailable',
    });

    assert.match(logs.join(''), /"requestId":"renew"/);
    if (failure === 'bad key') {
      assert.match(logs.join(''), /"status":401/);
    }
  });
}
