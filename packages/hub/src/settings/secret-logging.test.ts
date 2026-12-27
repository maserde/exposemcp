import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { startFakeCloudflare } from '@exposemcp/hub/testing/fake-cloudflare.ts';
import { startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import { HubConnection } from '@exposemcp/relay/hub-connection/hub-connection.ts';
import { createKeyPair, createLogger } from '@exposemcp/shared';
import { HubSettingsStore } from './hub-settings.ts';

/** Reads every raw line from the production application log writer. */
async function appLogs(dir: string): Promise<string> {
  const files = (await readdir(dir)).filter((name) => name.startsWith('app-'));
  return (await Promise.all(files.map((name) => readFile(join(dir, name), 'utf8')))).join('\n');
}

test('provider and Relay errors omit synthetic secrets from production logs', async (t: TestContext): Promise<void> => {
  const cloudflare = await startFakeCloudflare(t);
  const { paths, owner, workos } = await startTestHub(t, { cloudflareUrl: cloudflare.baseUrl, writeAppLogs: true });
  const workosKey = 'sk_test_r3b_wrong_api_key';
  const cloudflareToken = 'r3b_wrong_cloudflare_token';
  const lokiPassword = 'r3b_loki_password';
  const basic = Buffer.from(`fixture:${lokiPassword}`).toString('base64');
  const find = HubSettingsStore.prototype.find;
  t.mock.method(HubSettingsStore.prototype, 'find', async function (this: HubSettingsStore): ReturnType<typeof find> {
    const settings = await find.call(this);
    return settings && { ...settings, publicUrl: 'https://hub.example.test' };
  });

  let sawLokiAuth = false;
  const rejectingServer = createServer((request, response) => {
    if (request.url === '/loki/api/v1/push') {
      sawLokiAuth = request.headers.authorization === `Basic ${basic}`;
    }
    response.writeHead(400).end(lokiPassword);
  }).listen(0, '127.0.0.1');
  t.after(() => rejectingServer.close());
  await once(rejectingServer, 'listening');
  const { port } = rejectingServer.address() as AddressInfo;

  assert.ok(
    (await owner('PUT', '/api/v1/integrations/workos', { body: { ...workos.settings, apiKey: workosKey } })).status >=
      400,
  );
  assert.ok(
    (await owner('PUT', '/api/v1/integrations/cloudflare', { body: { apiToken: cloudflareToken } })).status >= 400,
  );
  assert.ok(
    (
      await owner('PUT', '/api/v1/integrations/loki', {
        body: { url: `http://127.0.0.1:${port}`, username: 'fixture', password: lokiPassword },
      })
    ).status >= 400,
  );
  assert.equal(sawLokiAuth, true);
  assert.ok(workos.state.requests.some(({ path }) => path === 'GET /user_management/users'));
  assert.ok(cloudflare.state.requests.some(({ path }) => path === '/client/v4/zones'));

  const keyPair = await createKeyPair();
  const relay = new HubConnection({
    url: `ws://127.0.0.1:${port}/api/v1/relay-connection`,
    relayId: 'rly_fixture',
    keyPair,
    hubPublicKey: (await createKeyPair()).publicKey,
    onHubKeyChange: async () => {},
    mcps: () => [],
    managementLevel: () => 'off',
    manage: async () => ({ status: 'refused' as const, code: 'not_allowed' as const }),
    callTool: async () => ({ content: [] }),
    logger: createLogger({ service: 'relay', dir: paths.logs, toStdout: false, level: 'debug' }),
  });
  t.after(() => relay.close());
  relay.start();
  await waitFor(async () => (await appLogs(paths.logs)).includes('hub_connection_error'));
  relay.close();

  const logs = await appLogs(paths.logs);
  for (const message of [
    'The WorkOS settings do not work',
    'The Cloudflare settings do not work',
    'The Loki settings do not work',
    'The Hub connection had an error',
  ]) {
    assert.ok(logs.includes(message), `missing expected failure: ${message}`);
  }
  for (const [label, value] of Object.entries({
    workosKey,
    cloudflareToken,
    lokiPassword,
    basic,
    relayKey: keyPair.privateKey.d,
  })) {
    assert.equal(logs.includes(value), false, `${label} must not appear anywhere in application logs`);
  }
});
