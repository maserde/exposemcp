import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { FakeWorkOs } from '@exposemcp/hub/testing/fake-workos.ts';
import { startFakeWorkOs } from '@exposemcp/hub/testing/fake-workos.ts';
import { WorkOS } from '@workos-inc/node';
import { oauthResources, redirectUris } from './workos-resources.ts';

interface WorkOsFixture {
  state: FakeWorkOs['state'];
  sdk: () => Promise<WorkOS>;
}

/** Uses the installed SDK against the local WorkOS fake. */
async function setup(t: TestContext): Promise<WorkOsFixture> {
  const { api, settings, state } = await startFakeWorkOs(t);
  const client = new WorkOS({ apiKey: settings.apiKey, ...api });
  return { state, sdk: async () => client };
}

for (const { adapter, endpoint, base } of [
  { adapter: redirectUris, endpoint: 'redirect_uris', base: 'https://hub.example.com/auth/callback' },
]) {
  const path = `/user_management/${endpoint}`;

  test(`${endpoint}: creates, finds across pages, and deletes by ID`, async (t) => {
    const { state, sdk } = await setup(t);
    state.pageSize = 1;
    const resources = adapter(sdk);
    assert.equal(await resources.find(base), null);
    const other = await resources.create(`${base}/other`);
    const id = await resources.create(base);
    assert.notEqual(other, id);
    const requestCount = state.requests.length;
    assert.deepEqual(await resources.find(base), { id, name: base, matches: true });
    assert.deepEqual(
      state.requests.slice(requestCount).map(({ path }) => path),
      [`GET ${path}`, `GET ${path}`],
    );
    await assert.rejects(resources.create(base), { status: 422 });
    await resources.delete(id);
    await resources.delete(id);
    assert.equal(await resources.find(base), null);
    assert.deepEqual(await resources.find(`${base}/other`), { id: other, name: `${base}/other`, matches: true });
  });

  test(`${endpoint}: passes errors through and never retries a failed create`, async (t) => {
    const { state, sdk } = await setup(t);
    const resources = adapter(sdk);
    state.failNext = { path: `POST ${path}`, status: 500 };
    await assert.rejects(resources.create(base), { status: 500 });
    assert.equal(state.requests.filter(({ path: requestPath }) => requestPath === `POST ${path}`).length, 1);
    const id = await resources.create(base);
    state.failNext = { path: `GET ${path}`, status: 403 };
    await assert.rejects(resources.find(base), { status: 403 });
    state.failNext = { path: `DELETE ${path}/${id}`, status: 403 };
    await assert.rejects(resources.delete(id), { status: 403 });
    assert.deepEqual(await resources.find(base), { id, name: base, matches: true });
  });
}

test('legacy OAuth removal ignores missing IDs and surfaces other failures', async (t) => {
  const { state, sdk } = await setup(t);
  const resources = oauthResources(sdk);
  const path = 'DELETE /user_management/authkit_oauth_resources/old';
  state.failNext = { path, status: 403 };

  await assert.rejects(resources.delete('old'), /Forced failure/);

  await resources.delete('old');

  assert.deepEqual(
    state.requests.map((request) => request.path),
    [path, path],
  );
});

test('redirect URIs match literally, even when a stored URI contains an asterisk', async (t) => {
  const { sdk } = await setup(t);
  const resources = redirectUris(sdk);
  const pattern = 'https://hub-*.example.com/auth/callback';
  const id = await resources.create(pattern);
  assert.equal(await resources.find('https://hub-files.example.com/auth/callback'), null);
  assert.deepEqual(await resources.find(pattern), { id, name: pattern, matches: true });
});
