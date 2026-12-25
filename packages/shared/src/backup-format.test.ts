import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Encrypter } from 'age-encryption';
import { readBackup } from './backup-format.ts';

test('rejects an authenticated export with an unsupported format version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'backup-format-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'future.age');
  const password = 'test fixture passphrase';
  const encrypter = new Encrypter();
  encrypter.setPassphrase(password);
  await writeFile(
    file,
    await encrypter.encrypt(
      JSON.stringify({
        kind: 'relay',
        version: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
        files: { 'mcp.json': 'e30=' },
      }),
    ),
    { mode: 0o600 },
  );
  await assert.rejects(readBackup(file, 'relay', password), /unsupported backup format version/);
});
