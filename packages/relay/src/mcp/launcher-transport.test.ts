import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { type Launch, sendMessage } from '@mcp-platform/shared';
import { startFakeLauncher } from '../testing/fake-launcher.ts';
import { LauncherTransport } from './launcher-transport.ts';

const launch: Launch = { mcp: 'test', source: { type: 'image', image: 'example', args: [] }, env: {}, allow: [] };
const onLog = () => {};

test('rejects failed, exited, and closed startup with the actual reason', { timeout: 3_000 }, async (t) => {
  const path = await startFakeLauncher(t, (request, socket) => {
    assert.equal(request.type, 'start');
    if (request.launch.mcp === 'failed') {
      sendMessage(socket, { type: 'failed', message: 'Image not found.' });
    } else if (request.launch.mcp === 'exited') {
      sendMessage(socket, { type: 'exited', exitCode: 1 });
    } else {
      socket.close(1000);
    }
  });
  for (const [mcp, expected] of [
    ['failed', /Image not found\./],
    ['exited', /exit code 1\./],
    ['closed', /closed with code 1000\./],
  ] as const) {
    const transport = new LauncherTransport({ socketPath: path, launch: { ...launch, mcp }, onLog });
    await assert.rejects(transport.start(), expected);
    await transport.close();
  }
});

test('reports a missing Launcher with the original ENOENT cause', { timeout: 3_000 }, async (t) => {
  const path = await startFakeLauncher(t, () => assert.fail('Unexpected connection to the Launcher'));
  const socketPath = join(dirname(path), 'missing.sock');
  const transport = new LauncherTransport({ socketPath, launch, onLog });
  await assert.rejects(transport.start(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'The Launcher is not running.');
    assert.ok(error.cause instanceof Error && 'code' in error.cause);
    assert.equal(error.cause.code, 'ENOENT');
    return true;
  });
  await transport.close();
});

test('repeated close stops the socket and reports onclose exactly once', { timeout: 3_000 }, async (t) => {
  const disconnected = Promise.withResolvers<void>();
  const path = await startFakeLauncher(t, (request, socket) => {
    assert.deepEqual(request, { type: 'start', launch });
    socket.once('close', () => disconnected.resolve());
    sendMessage(socket, { type: 'started' });
  });
  const transport = new LauncherTransport({ socketPath: path, launch, onLog });
  let closes = 0;
  transport.onclose = () => {
    closes += 1;
  };
  t.after(() => transport.close());
  await transport.start();
  await Promise.all([transport.close(), transport.close(), disconnected.promise]);
  await transport.close();
  assert.equal(closes, 1);
});

test('losing a started socket reports the error before onclose', { timeout: 3_000 }, async (t) => {
  const path = await startFakeLauncher(t, (request, socket) => {
    assert.equal(request.type, 'start');
    sendMessage(socket, { type: 'started' });
    socket.close(1001);
  });
  const closed = Promise.withResolvers<void>();
  const events: string[] = [];
  const transport = new LauncherTransport({ socketPath: path, launch, onLog });
  transport.onerror = (error) => {
    events.push(error.message);
  };
  transport.onclose = () => {
    events.push('closed');
    closed.resolve();
  };
  t.after(() => transport.close());
  await transport.start();
  await closed.promise;
  assert.deepEqual(events, ['The Launcher connection closed with code 1001.', 'closed']);
});
