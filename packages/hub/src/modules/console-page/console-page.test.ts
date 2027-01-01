import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { startTestHub } from '@exposemcp/hub/testing/start-test-hub.ts';

const SCRIPT = 'document.title = "ready";';
const PAGE = `<!doctype html><html><head><script type="module">${SCRIPT}</script></head><body></body></html>`;

/** Writes a small page in the place of the built console. */
async function writePage(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'console-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'index.html');
  await writeFile(file, PAGE);
  return file;
}

test('the Hub serves the console on its own hostname and never on the hostname of an MCP', async (t) => {
  const { visitor } = await startTestHub(t, { consolePage: await writePage(t) });
  const page = await visitor('GET', '/');
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.body, PAGE);

  const other = await visitor('GET', '/', { headers: { host: 'mcp-time.example.com' } });
  assert.deepEqual([other.status, other.body.code], [404, 'not_found']);
});

test('the console page allows only its own script and no other website', async (t) => {
  const { visitor } = await startTestHub(t, { consolePage: await writePage(t) });
  const { headers } = await visitor('GET', '/');
  const policy = String(headers['content-security-policy']);
  const hash = createHash('sha256').update(SCRIPT).digest('base64');
  assert.ok(policy.includes(`script-src 'sha256-${hash}';`));
  assert.ok(policy.includes("connect-src 'self'"));
  assert.ok(policy.includes("frame-ancestors 'none'"));
  assert.equal(headers['x-frame-options'], 'DENY');
});

test('a Hub without a built console has no start page', async (t) => {
  const { visitor } = await startTestHub(t);
  const page = await visitor('GET', '/');
  assert.deepEqual([page.status, page.body.code], [404, 'not_found']);
});
