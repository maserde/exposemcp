import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deleteOldLogs } from './cleanup.ts';

test('deletes only regular daily logs older than each UTC cutoff', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-retention-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const expected = [
    'app-2026-12-18.log',
    'audit-2026-09-26.log',
    'audit-inputs-2026-11-25.log',
    'relay-2026-12-25.log',
  ];
  const kept = [
    'app-2026-12-19.log',
    'audit-2026-09-27.log',
    'audit-inputs-2026-11-26.log',
    'relay-2026-12-26.log',
    'app-2025-02-29.log',
    'app-2025-01-01.log.bak',
    'app-2025-01-01.log\n',
    'custom-2025-01-01.log',
  ];
  await Promise.all([...expected, ...kept].map((name) => writeFile(join(dir, name), 'fixture')));
  await mkdir(join(dir, 'app-2025-01-02.log'));
  await symlink(join(dir, kept[0]!), join(dir, 'app-2025-01-03.log'));
  kept.push('app-2025-01-02.log', 'app-2025-01-03.log');

  const now = new Date('2026-12-27T01:00:00+02:00');
  const retention = { app: 7, audit: 90, 'audit-inputs': 30, relay: 0 };
  await assert.rejects(deleteOldLogs(dir, { ...retention, relay: -1 }, now), /retention days/);
  assert.equal((await readdir(dir)).length, expected.length + kept.length);
  assert.deepEqual(await deleteOldLogs(dir, retention, now), expected.slice().sort());
  assert.deepEqual((await readdir(dir)).sort(), kept.sort());
});
