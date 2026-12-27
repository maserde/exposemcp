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
  { adapter: oauthResources, endpoint: 'authkit_oauth_resources', base: 'https://mcp-files.example.com/mcp' },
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

test('OAuth resources prefer an exact match on a later page and accept only a leftmost hostname wildcard', async (t) => {
  const { state, sdk } = await setup(t);
  state.pageSize = 1;
  const resources = oauthResources(sdk);
  const address = 'https://mcp-files.example.com/mcp';
  for (const pattern of [
    'https://mcp-files.*.com/mcp',
    'https://mcp-files.example.com/*',
    'https://mcp-*.example.com/m*p',
  ]) {
    await resources.create(pattern);
  }
  assert.equal(await resources.find(address), null);
  const pattern = 'https://mcp-*.example.com/mcp';
  const wildcard = await resources.create(pattern);
  assert.deepEqual(await resources.find(address), { id: wildcard, name: pattern, matches: true });
  for (const name of [
    'https://hub.example.com/mcp',
    'https://mcp-a.b.example.com/mcp',
    'https://mcp-.example.com/mcp',
    'https://mcp-files.example.net/mcp',
    'https://mcp-files.example.com/other',
    'https://mcp-files.example.com/a/../mcp',
    'https://mcp-files.example.com:443/mcp',
    'https://mcp-files.example.com/mcp?extra=1',
    'http://mcp-files.example.com/mcp',
  ]) {
    assert.equal(await resources.find(name), null, name);
  }
  const exact = await resources.create(address);
  assert.deepEqual(await resources.find(address), { id: exact, name: address, matches: true });
});

test('redirect URIs match literally, even when a stored URI contains an asterisk', async (t) => {
  const { sdk } = await setup(t);
  const resources = redirectUris(sdk);
  const pattern = 'https://hub-*.example.com/auth/callback';
  const id = await resources.create(pattern);
  assert.equal(await resources.find('https://hub-files.example.com/auth/callback'), null);
  assert.deepEqual(await resources.find(pattern), { id, name: pattern, matches: true });
});
