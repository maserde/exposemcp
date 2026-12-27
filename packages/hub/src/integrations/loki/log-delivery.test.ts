import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import { type IntegrationSettings, Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { LogFollower } from '@exposemcp/shared';
import { LogDelivery } from './log-delivery.ts';

const OVERLAP_ROUNDS = 8;
const MAX_ACTIVE_FOLLOWERS = 1;
const LIFECYCLE_TIMEOUT_MS = 4_500;

/** Checks that a failed settings read does not stall later work or let followers outlive close. */
test('serializes overlapping starts and closes after a failed start', {
  timeout: LIFECYCLE_TIMEOUT_MS,
}, async (t: TestContext): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), 'log-delivery-'));
  t.after(async (): Promise<void> => rm(dir, { recursive: true, force: true }));
  const db = openDatabase(':memory:');
  t.after(async (): Promise<void> => db.destroy());
  const encryption = await Encryption.create(join(dir, 'encryption-key.json'));
  const integrations = new Integrations(new SettingsRepository(db), encryption);
  const active = new Set<LogFollower>();
  let mostActive = 0;
  t.mock.method(LogFollower.prototype, 'start', function (this: LogFollower): void {
    active.add(this);
    mostActive = Math.max(mostActive, active.size);
  });
  t.mock.method(LogFollower.prototype, 'close', async function (this: LogFollower): Promise<void> {
    await Promise.resolve();
    active.delete(this);
  });
  const firstRead = Promise.withResolvers<IntegrationSettings<'loki'> | null>();
  const reading = Promise.withResolvers<void>();
  let first = true;
  let saved: IntegrationSettings<'loki'> | null = {
    url: 'https://loki.example.test',
    username: null,
    password: null,
    tenantId: null,
  };
  t.mock.method(integrations, 'find', async (): Promise<IntegrationSettings<'loki'> | null> => {
    if (first) {
      first = false;
      reading.resolve();
      return firstRead.promise;
    }
    return saved;
  });
  const delivery = new LogDelivery({ dir, checkpointFile: join(dir, 'positions.json'), integrations, encryption });
  const failure = 'fixture settings read failed';
  const failing = assert.rejects(delivery.start(), { message: failure });
  await reading.promise;
  const changes: Promise<void>[] = [];
  for (let index = 0; index < OVERLAP_ROUNDS; index++) {
    changes.push(delivery.start(), delivery.close(), delivery.start());
  }
  const closing = delivery.close();
  firstRead.reject(new Error(failure));
  await Promise.all([failing, ...changes, closing]);
  assert.equal(mostActive, MAX_ACTIVE_FOLLOWERS);
  assert.equal(active.size, 0);

  await delivery.start();
  assert.equal(active.size, MAX_ACTIVE_FOLLOWERS);
  saved = null;
  await delivery.start();
  assert.equal(active.size, 0);
});
