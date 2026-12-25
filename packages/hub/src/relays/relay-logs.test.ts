import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RelayLogs } from './relay-logs.ts';

test('limits the logs of each Relay for one day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T10:00:00.000Z') });
  const dir = await mkdtemp(join(tmpdir(), 'relay-logs-'));
  t.after(() => rm(dir, { recursive: true }));
  const logs = new RelayLogs(dir, 400);
  const entry = { time: '2026-12-25T09:00:00.000Z', level: 'info', service: 'x', message: 'x'.repeat(100) };
  logs.save('rly_1', [entry]);
  assert.throws(() => logs.save('rly_1', [entry, entry]), /more than 400 bytes/);
  logs.save('rly_2', [entry]);
  t.mock.timers.setTime(Date.parse('2026-12-26T00:00:01.000Z'));
  logs.save('rly_1', [entry]);
  assert.deepEqual((await readdir(dir)).sort(), ['relay-2026-12-25.log', 'relay-2026-12-26.log']);
  const first = await readFile(join(dir, 'relay-2026-12-25.log'), 'utf8');
  assert.equal(first.trim().split('\n').length, 2, 'a refused batch leaves nothing behind');
});
