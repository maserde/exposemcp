import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

test('the API code of the console matches the routes of the Hub', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'console-api-'));
  t.after(() => rm(dir, { recursive: true }));
  const cwd = fileURLToPath(new URL('../..', import.meta.url));
  await promisify(execFile)(process.execPath, ['generate-api.mjs', dir], { cwd });
  for (const file of ['types.gen.ts', 'sdk.gen.ts']) {
    const saved = await readFile(new URL(`generated/${file}`, import.meta.url), 'utf8');
    assert.ok(
      saved === (await readFile(join(dir, file), 'utf8')),
      `${file} is old. Run: npm run api -w @exposemcp/console`,
    );
  }
});
