import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHub } from '@exposemcp/hub/hub.ts';
import { WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import { readTestAudit } from '@exposemcp/hub/testing/read-test-audit.ts';
import { startTestHub, waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import Sqlite from 'better-sqlite3';
import pino from 'pino';
import { replaceEncryptionKey, setUpHub } from './set-up-hub.ts';

const logger = pino({ level: 'silent' });

test('saves nothing when WorkOS does not accept the settings', async (t) => {
  const { paths, url, workos, visitor } = await startTestHub(t);
  const input = { publicUrl: 'https://new.example.com', ownerEmail: 'new@example.com' };

  const wrong = { ...workos.settings, apiKey: 'sk_wrong' };
  await assert.rejects(setUpHub(paths, { ...input, workos: wrong }, workos.api), /WorkOS did not accept/);

  const other = { ...workos.settings, authkitUrl: workos.settings.authkitUrl.replace('127.0.0.1', 'localhost') };
  await assert.rejects(setUpHub(paths, { ...input, workos: other }, workos.api), /hub login-provider change/);

  const { headers } = await visitor('GET', '/auth/login');
  assert.ok(String(headers.location).includes(encodeURIComponent(url)), 'the old settings still work');
});

test('a running Hub uses a new setup at once', async (t) => {
  const { paths, workos, visitor } = await startTestHub(t);
  const input = { publicUrl: 'https://new.example.com', ownerEmail: 'new@example.com', workos: workos.settings };
  await setUpHub(paths, input, workos.api);
  assert.equal((await visitor('GET', '/auth/login')).status, 404);
  assert.equal((await visitor('GET', '/auth/login', { headers: { host: 'new.example.com' } })).status, 302);
});

test('does not start without its encryption key, until the key is replaced and the Hub is set up again', async (t) => {
  const { paths, owner, workos } = await startTestHub(t);
  await assert.rejects(replaceEncryptionKey(paths), /still has its encryption key/);
  await writeFile(join(paths.logs, 'audit-inputs-2026-12-24.log'), '{}\n');
  await rm(paths.encryptionKey);
  await assert.rejects(createHub({ paths, logger }), /hub encryption create/);
  await replaceEncryptionKey(paths);
  assert.ok(!(await readdir(paths.logs)).some((file) => file.startsWith('audit-inputs')));
  assert.equal((await owner('GET', '/api/v1/integrations')).body.items[0].configured, false);
  await setUpHub(
    paths,
    { publicUrl: 'https://a.example.com', ownerEmail: 'a@b.co', workos: workos.settings },
    workos.api,
  );
  const hub = await createHub({ paths, logger });
  await hub.close();
});

test('legacy key recovery preserves the AuthKit identity without the old encryption key', async (t) => {
  const { paths, url, workos } = await startTestHub(t);
  const database = new Sqlite(paths.database);
  try {
    database.prepare("DELETE FROM settings WHERE name = 'login_provider'").run();
  } finally {
    database.close();
  }

  await rm(paths.encryptionKey);
  await replaceEncryptionKey(paths);

  const address = { publicUrl: url, ownerEmail: 'owner@example.com' };
  const settings = { issuerUrl: 'https://other.example.com', clientId: 'hub', clientSecret: 'test-only' };
  await assert.rejects(setUpHub(paths, { ...address, provider: 'keycloak', settings }), /hub login-provider change/);

  const other = { ...workos.settings, authkitUrl: 'https://other.example.com' };
  await assert.rejects(setUpHub(paths, { ...address, workos: other }, workos.api), /hub login-provider change/);

  await setUpHub(paths, { ...address, workos: workos.settings }, workos.api);
});

test('sends the audit log to Loki as soon as Loki is set up', async (t) => {
  const { owner } = await startTestHub(t);
  const lines: Record<string, unknown>[] = [];
  const loki = createServer(async (request, response) => {
    let text = '';
    for await (const part of request) {
      text += part;
    }
    if (request.headers.authorization !== `Basic ${Buffer.from('hub:right-password').toString('base64')}`) {
      return void response.writeHead(401).end();
    }
    for (const { values } of JSON.parse(text).streams) {
      lines.push(...values.map(([, line]: [string, string]) => JSON.parse(line)));
    }
    response.writeHead(204).end();
  }).listen(0, '127.0.0.1');
  t.after(() => loki.close());
  await once(loki, 'listening');
  const body = {
    url: `http://127.0.0.1:${(loki.address() as AddressInfo).port}`,
    username: 'hub',
    password: 'wrong-password',
  };
  const refused = await owner('PUT', '/api/v1/integrations/loki', { body });
  assert.deepEqual([refused.status, refused.body.code], [422, 'integration_test_failed']);
  assert.ok(!JSON.stringify(refused.body).includes('wrong-password'));
  const saved = await owner('PUT', '/api/v1/integrations/loki', { body: { ...body, password: 'right-password' } });
  assert.deepEqual([saved.status, saved.body.settings.password], [200, '••••']);
  await waitFor(() => lines.some(({ event }) => event === 'hub_set_up'));
  await owner('POST', '/api/v1/relays', { body: { name: 'home' } });
  await waitFor(() => lines.some(({ event, actor }) => event === 'owner_change' && actor === 'local_cli'));
  await owner('DELETE', '/api/v1/integrations/loki');
});

test('setup rolls back the WorkOS write if the Hub settings write fails', async (t) => {
  const { paths, url, workos, visitor } = await startTestHub(t);
  const db = new Sqlite(paths.database);
  t.after(() => db.close());
  const rows = db.prepare("SELECT name, value, updated_at FROM settings WHERE name IN ('hub', 'workos') ORDER BY name");
  const previous = JSON.stringify(rows.all());
  const before = (await readTestAudit(paths.logs)).filter(({ event }) => event === 'hub_set_up').length;
  const validate = WorkOsConnection.prototype.test;
  const checked = t.mock.method(
    WorkOsConnection.prototype,
    'test',
    async function (this: WorkOsConnection): Promise<void> {
      await validate.call(this, workos.settings);
    },
  );
  db.exec(
    "CREATE TRIGGER test_refuse_hub BEFORE UPDATE ON settings WHEN NEW.name = 'hub' BEGIN SELECT RAISE(ABORT, 'fixture Hub save failed'); END",
  );
  await assert.rejects(
    setUpHub(
      paths,
      {
        publicUrl: 'https://new.example.com',
        ownerEmail: 'new@example.com',
        workos: { ...workos.settings, clientId: 'client_replacement' },
      },
      workos.api,
    ),
    { message: 'fixture Hub save failed' },
  );
  assert.equal(checked.mock.callCount(), 1);
  assert.ok(JSON.stringify(rows.all()) === previous, 'both settings rows must stay byte-for-byte unchanged');
  assert.equal((await readTestAudit(paths.logs)).filter(({ event }) => event === 'hub_set_up').length, before);
  const { headers } = await visitor('GET', '/auth/login');
  assert.ok(String(headers.location).includes(encodeURIComponent(url)), 'the old login still works');
});
