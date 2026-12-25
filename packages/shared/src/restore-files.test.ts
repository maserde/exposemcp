import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeBackupDirectory, restoreFiles } from './restore-files.ts';

for (const names of [
  ['hub.sqlite-wal', 'hub.sqlite-shm', 'hub.sqlite', 'hub-identity.json'],
  ['.env', 'mcp.json', 'relay.json'],
]) {
  test(`rolls back all real files after a mid-restore failure (${names.includes('hub.sqlite') ? 'Hub' : 'Relay'})`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'restore-files-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const backups = join(dir, 'backups');
    await makeBackupDirectory(backups);
    const destinations = names.map((name) => join(dir, name));
    for (const [index, path] of destinations.entries()) {
      await writeFile(path, `old-${index}`);
    }
    const valid = join(backups, 'staged');
    await writeFile(valid, 'new');
    const staged = new Map([
      [destinations.at(-2)!, valid],
      [destinations.at(-1)!, join(backups, 'missing')],
    ]);
    await assert.rejects(restoreFiles(backups, destinations, staged, true), { code: 'ENOENT' });
    for (const [index, path] of destinations.entries()) {
      assert.equal(await readFile(path, 'utf8'), `old-${index}`);
    }
    assert.deepEqual(await readdir(backups), ['staged']);
    assert.equal(await readFile(valid, 'utf8'), 'new');
  });
}
