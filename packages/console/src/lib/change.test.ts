import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { HubError } from '@exposemcp/console/api/load.ts';
import { type Source, setSource } from '@exposemcp/console/data/source.ts';

// The module of the messages reads the address of the page when it starts.
Object.assign(globalThis, { location: { hash: '' }, addEventListener: () => {}, scrollTo: () => {} });
const { change, changeState, endLoginWait } = await import('./change.ts');
const { toasts } = await import('./ui.ts');

const refresh = mock.fn(async () => {});
beforeEach(() => {
  refresh.mock.resetCalls();
  toasts.value = [];
  Object.assign(changeState, { running: false, problem: '', loginNeeded: false, dialogs: 0 });
  setSource({ refresh } as unknown as Source);
});
const old = async (): Promise<void> => {
  throw new HubError('Log in again.', 403, 'fresh_login_needed');
};

test('a saved change reads the data again and tells the person', async () => {
  assert.equal(await change(async () => {}, 'Saved'), true);
  assert.equal(refresh.mock.callCount(), 1);
  assert.deepEqual([toasts.value[0]?.title, toasts.value[0]?.tone], ['Saved', 'ok']);
});

test('a problem shows in the open dialog, or as a message without one', async () => {
  const fail = async (): Promise<void> => {
    throw new Error('The name is taken.');
  };
  changeState.dialogs = 1;
  assert.equal(await change(fail, 'Saved'), false);
  assert.deepEqual([changeState.problem, toasts.value.length], ['The name is taken.', 0]);

  changeState.dialogs = 0;
  await change(fail, 'Saved');
  assert.deepEqual(
    [changeState.problem, toasts.value[0]?.title, toasts.value[0]?.tone],
    ['', 'The name is taken.', 'bad'],
  );
  // A part of a change can be saved, so the page reads the data also after a problem.
  assert.equal(refresh.mock.callCount(), 2);
});

test('a second click does not send the change twice', async () => {
  const run = mock.fn(async () => {});
  assert.deepEqual(await Promise.all([change(run), change(run)]), [true, false]);
  assert.equal(run.mock.callCount(), 1);
});

test('a change waits for a new login, and then it runs again', async () => {
  let isFresh = false;
  const run = mock.fn(async () => (isFresh ? undefined : old()));
  const result = change(run, 'Saved');
  await new Promise(setImmediate);
  assert.deepEqual([changeState.loginNeeded, changeState.running], [true, false]);

  isFresh = true;
  endLoginWait(true);
  assert.equal(await result, true);
  assert.deepEqual([run.mock.callCount(), changeState.loginNeeded], [2, false]);
});

test('without a new login the change is not saved, and there is no error', async () => {
  const result = change(old, 'Saved');
  await new Promise(setImmediate);
  endLoginWait(false);
  assert.equal(await result, false);
  assert.deepEqual([changeState.problem, toasts.value.length], ['', 0]);
});
