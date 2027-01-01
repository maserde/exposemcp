import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@exposemcp/console/api/generated/client/index.ts';
import { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';
import { endSession, hubClient, readSession } from './session.ts';

test('the console reads the session of a real Hub and ends it', async (t) => {
  const { url, logIn } = await startTestHub(t);
  assert.deepEqual(await readSession(hubClient(url)), { status: 'signed-out' });

  const { cookies } = await logIn();
  const cookie = cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ');
  const browser = createClient({ baseUrl: url, headers: { cookie, origin: url } });
  const state = await readSession(browser);
  assert.equal(state.status, 'signed-in');
  assert.ok(state.status === 'signed-in' && state.session.role === 'owner');

  assert.match((await endSession(browser))!, /logout/);
  assert.deepEqual(await readSession(browser), { status: 'signed-out' });
});

test('a Hub that does not answer is an error, not a signed-out person', async () => {
  const offline = createClient({ baseUrl: 'http://127.0.0.1:1' });
  assert.deepEqual(await readSession(offline), {
    status: 'failed',
    message: 'The Hub did not answer. Check your connection and try again.',
  });
  assert.equal(await endSession(offline), null);
});
