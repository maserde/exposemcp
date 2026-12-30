import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { LocalIssuer } from '@exposemcp/hub/testing/local-oidc.ts';
import { startCliHub } from '@exposemcp/hub/testing/start-cli-hub.ts';
import { online, startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import pino from 'pino';
import { OidcConnection } from './oidc-connection.ts';
import { DiscoveryCache } from './oidc-discovery.ts';

const email = 'reader@example.com';
const loginUrl = 'https://hub.example.com/auth/login';

interface InvitationFixture {
  issuer: LocalIssuer;
  connection: OidcConnection;
}

/** Exercises the HTTP delivery contract and audits every captured provider log. */
async function setup(t: TestContext): Promise<InvitationFixture> {
  const issuer = new LocalIssuer(t);
  await issuer.setup('https://hub.example.com');
  issuer.settings.invitationUrl = `${issuer.settings.issuerUrl}/invite`;

  const logs: string[] = [];
  const logger = pino({}, { write: (line: string) => logs.push(line) });
  t.after(() => {
    assert.ok(logs.length);
    assert.doesNotMatch(logs.join(''), /reader@|test-only-client-secret|private-invitation-answer|Basic /);
  });

  const connection = new OidcConnection({ logger, settings: issuer.settings, discovery: new DiscoveryCache() });

  return { issuer, connection };
}

test('an accepted invitation posts only the email and login URL with HTTP Basic', async (t) => {
  const { issuer, connection } = await setup(t);

  const delivery = await connection.invite(email, 'invite', loginUrl);

  assert.equal(delivery, 'sent');
  assert.deepEqual(issuer.invitations, [
    {
      authorization: `Basic ${Buffer.from('hub-test:test-only-client-secret').toString('base64')}`,
      payload: { email, loginUrl },
    },
  ]);
});

for (const [status, expected] of [
  [403, 422],
  [429, 422],
  [503, 503],
  [307, 503],
] as const) {
  test(`invitation ${status} returns ${expected} without forwarding the body or following redirects`, async (t) => {
    const { issuer, connection } = await setup(t);
    issuer.invitationStatus = status;

    await assert.rejects(connection.invite(email, 'invite', loginUrl), (error: Error & { status: number }) => {
      assert.equal(error.status, expected);
      assert.doesNotMatch(error.message, /private-invitation-answer|reader@/);

      return true;
    });

    assert.equal(issuer.invitations.length, 1);
  });
}

test('an invitation timeout is unavailable without waiting or retrying', async (t) => {
  const { connection } = await setup(t);
  const timeout = t.mock.method(AbortSignal, 'timeout', () =>
    AbortSignal.abort(new DOMException('expired', 'TimeoutError')),
  );

  await assert.rejects(connection.invite(email, 'invite', loginUrl), { status: 503 });

  assert.equal(timeout.mock.calls[0]?.arguments[0], 10_000);
});

test('the API returns a public link until a tested invitation address is saved', async (t) => {
  const issuer = new LocalIssuer(t);
  const hub = await startTestHub(t, { setupInput: (url) => issuer.setup(url) });
  await hub.connectRelay('office', [online('files', ['read'])]);
  const mcp = await hub.expose('files');

  const created = await hub.owner('POST', '/api/v1/users', { body: { email, mcpIds: [mcp.id] } });

  const link = { status: 'link_only', loginUrl: `${hub.url}/auth/login` };
  assert.deepEqual(created.body.invitation, link);

  const path = `/api/v1/users/${created.body.id}/invitations`;
  assert.deepEqual((await hub.owner('POST', path)).body, link);

  const body = { ...issuer.settings, invitationUrl: `${issuer.settings.issuerUrl}/invite` };
  assert.equal((await hub.owner('PUT', '/api/v1/integrations/oidc', { body })).status, 200);

  assert.deepEqual((await hub.owner('POST', path)).body, { status: 'sent', reason: null });
  assert.equal(issuer.invitations.length, 1);
});

for (const provider of ['oidc', 'keycloak'] as const) {
  test(`${provider} setup checklist and integration repair use a hidden secret`, async (t) => {
    const issuer = new LocalIssuer(t);
    const hub = await startCliHub(t, { setupInput: (url) => issuer.setup(url, provider) });
    const options = `--issuer-url ${issuer.settings.issuerUrl} --client-id hub-test`;
    const input = `${issuer.settings.clientSecret}\n`;

    const result = await hub.cli(
      `setup --provider ${provider} --url ${hub.url} --email owner@example.com ${options}`,
      input,
    );

    assert.equal(result.code, 0, result.stderr);
    assert.ok(result.stdout.includes(`${hub.url}/auth/login`));
    assert.ok(result.stdout.includes(`${hub.url}/api/v1/session`));
    assert.doesNotMatch(result.stdout, /auth\/callback|redirect URI|PKCE|code flow/i);
    assert.doesNotMatch(result.stdout + result.stderr, /test-only-client-secret/);

    const saved = await hub.cli(`integrations set ${provider} ${options}`, input);

    assert.equal(saved.code, 0, saved.stderr);
    assert.doesNotMatch(saved.stdout + saved.stderr, /test-only-client-secret/);
  });
}

test('Keycloak CLI reports no email and prints the link on create and retry', async (t) => {
  const issuer = new LocalIssuer(t);
  const hub = await startCliHub(t, { setupInput: (url) => issuer.setup(url, 'keycloak') });
  await hub.connectRelay('office', [online('files', ['read'])]);

  for (const command of ['users allow reader@example.com --mcp files', 'users invite reader@example.com']) {
    const result = await hub.cli(command);

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /No email was sent/);
    assert.ok(result.stdout.includes(`${hub.url}/auth/login`));
  }
});

test('setup rejects options from another provider and never accepts a secret option', async (t) => {
  const { cli } = await startCliHub(t);

  for (const options of [
    '--provider keycloak --invitation-url',
    '--provider oidc --authkit-url',
    '--issuer-url',
    '--client-secret',
  ]) {
    const result = await cli(`setup ${options} https://issuer.example.com`);

    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /cannot be used|unknown option/);
  }
});
