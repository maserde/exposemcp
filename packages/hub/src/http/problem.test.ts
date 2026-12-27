import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';

test('unknown addresses, broken JSON and wrong input give a problem response', async (t) => {
  const { url, owner } = await startTestHub(t);
  const missing = await fetch(new URL('/nothing', url));
  assert.deepEqual([missing.status, ((await missing.json()) as { code: string }).code], [404, 'not_found']);
  const headers = { 'content-type': 'application/json' };
  const broken = await fetch(new URL('/api/v1/pairings', url), { method: 'POST', headers, body: '{' });
  assert.deepEqual([broken.status, ((await broken.json()) as { code: string }).code], [400, 'invalid_request']);
  const wrong = await owner('POST', '/api/v1/api-keys', { body: { name: '', access: [] } });
  assert.deepEqual([wrong.status, wrong.body.errors.map(({ field }: any) => field)], [422, ['name', 'expiresAt']]);
  const { body } = await owner('GET', '/api/v1/openapi.json');
  assert.ok(body.paths['/api/v1/api-keys'].post.requestBody);
});
