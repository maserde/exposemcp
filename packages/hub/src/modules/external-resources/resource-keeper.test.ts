import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ExternalResourceType } from '@exposemcp/hub/db/database.ts';
import { openDatabase } from '@exposemcp/hub/db/database.ts';
import { migrateToLatest } from '@exposemcp/hub/db/migrate.ts';
import type { ExternalResources, FoundResource } from '@exposemcp/hub/integrations/external-resource.ts';
import pino from 'pino';
import { ExternalResourceRepository } from './external-resource-repository.ts';
import type { WantedResource } from './resource-keeper.ts';
import { ResourceKeeper } from './resource-keeper.ts';

interface VendorState {
  items: FoundResource[];
  creates: number;
  failure: null | 'refused' | 'lost_before' | 'lost_after';
}
interface ResourceKeeperFixture {
  keeper: ResourceKeeper;
  saved: ExternalResourceRepository;
  service: VendorState;
  wanted: FixtureResource;
}
interface FixtureResource extends WantedResource {
  api: Pick<ExternalResources, 'find' | 'create' | 'delete'>;
}

/** A service that can lose its answer after it created something. */
async function setup(t: TestContext, type: ExternalResourceType = 'dns_record'): Promise<ResourceKeeperFixture> {
  const db = openDatabase(':memory:');
  t.after(() => db.destroy());
  await migrateToLatest(db);
  const saved = new ExternalResourceRepository(db);
  const service = {
    items: [] as FoundResource[],
    creates: 0,
    failure: null as null | 'refused' | 'lost_before' | 'lost_after',
  };
  const fail = (when: string): void => {
    if (service.failure === when) {
      service.failure = null;
      throw Object.assign(new Error(when), when === 'refused' ? { status: 403 } : {});
    }
  };
  const api = {
    find: async (name: string) => service.items.find((item) => item.name === name || item.name === '*') ?? null,
    create: async (name: string) => {
      service.creates++;
      fail('refused');
      fail('lost_before');
      const id = `id_${service.creates}`;
      service.items.push({ id, name, matches: true });
      fail('lost_after');
      return id;
    },
    delete: async (id: string) => {
      service.items = service.items.filter((item) => item.id !== id);
    },
  };
  const wanted = { type, name: 'a.example.com', api };
  return { keeper: new ResourceKeeper(saved, pino({ level: 'silent' })), saved, service, wanted };
}
const once = { repair: false };
const repair = { repair: true };

test('creates a resource once, and removes it again', async (t) => {
  const { keeper, saved, service, wanted } = await setup(t);
  assert.deepEqual(await keeper.ensure(wanted, once), { status: 'ok', id: 'id_1' });
  assert.deepEqual(await keeper.ensure(wanted, once), { status: 'ok', id: 'id_1' });
  assert.equal(service.creates, 1);
  await keeper.remove(wanted);
  assert.deepEqual([service.items, await saved.list()], [[], []]);
});

test('a retry after a lost answer makes no duplicate', async (t) => {
  for (const failure of ['lost_before', 'lost_after'] as const) {
    const { keeper, saved, service, wanted } = await setup(t);
    service.failure = failure;
    await assert.rejects(keeper.ensure(wanted, once), { message: failure });
    assert.equal((await keeper.check(wanted)).status, 'not_created');
    assert.equal((await keeper.ensure(wanted, once)).status, 'ok');
    assert.equal(service.items.length, 1);
    assert.equal((await saved.list())[0]!.externalId, service.items[0]!.id);
  }
});

test('removes a resource whose answer got lost', async (t) => {
  const { keeper, saved, service, wanted } = await setup(t);
  service.failure = 'lost_after';
  await assert.rejects(keeper.ensure(wanted, once));
  await keeper.remove(wanted);
  assert.deepEqual([service.items, await saved.list()], [[], []]);
});

test('never changes or deletes what it did not create', async (t) => {
  for (const [matches, status] of [
    [true, 'external'],
    [false, 'conflict'],
  ] as const) {
    const { keeper, service, wanted } = await setup(t);
    const foreign = { id: 'foreign', name: wanted.name, matches };
    service.items.push(foreign);
    for (const options of [once, repair]) {
      assert.equal((await keeper.ensure(wanted, options)).status, status);
    }
    await keeper.remove(wanted);
    assert.deepEqual([service.items, service.creates], [[foreign], 0]);
  }
});

test('after a failed step, something from the owner is still not its own', async (t) => {
  for (const [failure, foreign, status] of [
    // The service said no, so what appears later is from somebody else.
    ['refused', { id: 'foreign', name: 'a.example.com', matches: true }, 'external'],
    ['lost_before', { id: 'foreign', name: '*', matches: true }, 'external'],
    ['lost_before', { id: 'foreign', name: 'a.example.com', matches: false }, 'conflict'],
  ] as const) {
    const { keeper, service, wanted } = await setup(t);
    service.failure = failure;
    await assert.rejects(keeper.ensure(wanted, once));
    service.items.push(foreign);
    assert.equal((await keeper.ensure(wanted, repair)).status, status);
    await keeper.remove(wanted);
    assert.deepEqual(service.items, [foreign]);
  }
});

test('shows changes from outside, and restores them only on request', async (t) => {
  const { keeper, service, wanted } = await setup(t);
  await keeper.ensure(wanted, once);
  service.items[0]!.matches = false;
  assert.equal((await keeper.ensure(wanted, once)).status, 'changed');
  assert.equal(service.creates, 1);
  assert.deepEqual(await keeper.ensure(wanted, repair), { status: 'ok', id: 'id_2' });
  assert.equal(service.items.length, 1);

  service.items = [];
  assert.equal((await keeper.ensure(wanted, once)).status, 'missing');
  assert.equal((await keeper.ensure(wanted, repair)).status, 'ok');

  // Somebody replaced it with their own one.
  const foreign = { id: 'foreign', name: wanted.name, matches: false };
  service.items = [foreign];
  assert.equal((await keeper.ensure(wanted, once)).status, 'changed');
  assert.equal((await keeper.ensure(wanted, repair)).status, 'conflict');
  assert.deepEqual(service.items, [foreign]);
});

test('finishes and repairs a tunnel without a new one', async (t) => {
  const { keeper, service, wanted } = await setup(t, 'tunnel');
  service.failure = 'lost_after';
  await assert.rejects(keeper.ensure(wanted, once));
  const [tunnel] = service.items;
  tunnel!.matches = false;
  const restorable = {
    ...wanted,
    api: { ...wanted.api, restore: async () => void Object.assign(tunnel!, { matches: true }) },
  };
  assert.deepEqual(await keeper.ensure(restorable, once), { status: 'ok', id: 'id_1' });
  // A running tunnel keeps its ID, so the DNS records stay correct.
  tunnel!.matches = false;
  assert.equal((await keeper.ensure(restorable, once)).status, 'changed');
  assert.deepEqual(await keeper.ensure(restorable, repair), { status: 'ok', id: 'id_1' });
  assert.deepEqual([service.creates, tunnel!.matches], [1, true]);
});

test('uses a composite lookup and only rechecks ownership when repair may change a vendor resource', async (t: TestContext): Promise<void> => {
  const { keeper, saved, wanted } = await setup(t);
  await saved.save({ type: 'redirect_uri', name: wanted.name, externalId: 'other-type' });
  await saved.save({ type: wanted.type, name: wanted.name, externalId: 'owned' });
  assert.equal((await saved.find(wanted))?.externalId, 'owned');
  assert.equal((await saved.find({ type: 'redirect_uri', name: wanted.name }))?.externalId, 'other-type');
  assert.equal(await saved.find({ type: wanted.type, name: 'untracked.example.com' }), undefined);
  const list = t.mock.method(saved, 'list');
  const find = t.mock.method(saved, 'find');
  const events: string[] = [];
  const resource = {
    ...wanted,
    api: {
      ...wanted.api,
      /** Simulates an ownership change while the provider lookup is in progress. */
      async find(name: string): Promise<FoundResource> {
        events.push(`find ${name}`);
        await saved.save({ type: wanted.type, name, externalId: 'now-owned' });
        return { id: 'owned', name, matches: false };
      },
      /** Records an unexpected write to the provider. */
      async delete(id: string): Promise<void> {
        events.push(`delete ${id}`);
      },
    },
  };
  assert.deepEqual(await keeper.ensure(resource, once), { status: 'changed', id: 'owned' });
  assert.equal(find.mock.callCount(), 1);
  await saved.save({ type: wanted.type, name: wanted.name, externalId: 'owned' });
  assert.deepEqual(await keeper.ensure(resource, repair), { status: 'conflict', id: 'owned' });
  assert.equal(find.mock.callCount(), 4);
  assert.equal(list.mock.callCount(), 0);
  assert.deepEqual(
    events,
    Array.from({ length: 3 }, () => `find ${wanted.name}`),
  );
});

/** Verifies that repair stops without mutating anything if its ownership record disappears. */
test('does not restore, delete, or create a vendor resource after losing its saved ownership', async (t: TestContext): Promise<void> => {
  const { keeper, saved, wanted } = await setup(t);
  for (const found of [{ id: 'owned', name: wanted.name, matches: false }, null]) {
    await saved.save({ type: wanted.type, name: wanted.name, externalId: 'owned' });
    const writes: string[] = [];
    let lookups = 0;
    const resource = {
      ...wanted,
      api: {
        /** Simulates the saved row disappearing during the vendor lookup. */
        async find(): Promise<FoundResource | null> {
          lookups++;
          await saved.delete(wanted);
          return found;
        },
        /** Records an unexpected vendor create. */
        async create(): Promise<string> {
          writes.push('create');
          return 'new';
        },
        /** Records an unexpected vendor restore. */
        async restore(): Promise<void> {
          writes.push('restore');
        },
        /** Records an unexpected vendor delete. */
        async delete(): Promise<void> {
          writes.push('delete');
        },
      },
    };
    assert.deepEqual(
      await keeper.ensure(resource, repair),
      found ? { status: 'conflict', id: 'owned' } : { status: 'not_created', id: null },
    );
    assert.deepEqual(writes, []);
    assert.equal(lookups, 1);
    assert.equal(await saved.find(wanted), undefined);
  }
});
