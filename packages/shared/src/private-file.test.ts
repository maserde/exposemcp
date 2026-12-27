import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createKeyPair, keyPairSchema } from '@exposemcp/shared/identity/key-pair.ts';
import { z } from 'zod';
import { createPrivateFile, readPrivateFile, replacePrivateFile, withFileLock } from './private-file.ts';

test('keeps private data for the owner only, and never replaces it by accident', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'private-'));
  t.after(() => rm(dir, { recursive: true }));
  const [file, first, second] = [join(dir, 'key.json'), await createKeyPair(), await createKeyPair()];
  assert.equal(await readPrivateFile(file, keyPairSchema), null);
  await createPrivateFile(file, first);
  await assert.rejects(createPrivateFile(file, second), { code: 'EEXIST' });
  assert.deepEqual(await readPrivateFile(file, keyPairSchema), first);
  await replacePrivateFile(file, second);
  assert.deepEqual(await readPrivateFile(file, keyPairSchema), second);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test('a damaged file is an error that does not show its content', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'private-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'key.json');
  for (const text of ['{"privateKey":"very-secret', '{"privateKey":"very-secret"}']) {
    await writeFile(file, text);
    await assert.rejects(
      readPrivateFile(file, keyPairSchema),
      (error: Error) =>
        /damaged/.test(error.message) && !JSON.stringify([error.message, String(error.cause)]).includes('very-secret'),
    );
  }
});

test('a lock keeps every change of parallel writers, and names the lock file if it stays', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'private-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'count.json');
  await createPrivateFile(file, 0);
  await Promise.all(
    Array.from({ length: 20 }, () =>
      withFileLock(file, async () => replacePrivateFile(file, ((await readPrivateFile(file, z.number())) ?? 0) + 1)),
    ),
  );
  assert.equal(await readPrivateFile(file, z.number()), 20);
  await assert.rejects(
    withFileLock(file, async () => {
      throw new Error('failed change');
    }),
    /failed change/,
  );
  assert.deepEqual(await readdir(dir), ['count.json'], 'no lock or temporary file stays');
  await writeFile(`${file}.lock`, '');
  await assert.rejects(
    withFileLock(file, async () => undefined),
    /Another process changes .*count\.json\. .*delete .*count\.json\.lock/,
  );
});
