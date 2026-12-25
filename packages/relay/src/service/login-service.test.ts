import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchAgent, readLaunchdState, readSystemdState, systemdUnit } from './login-service.ts';

const settings = {
  command: ['/Users/a b/node', '/x/relay.mjs', 'run'],
  env: { PATH: '/bin:/a&b', DATA_DIR: '/home/50%/$x/"q"' },
  errorFile: '/data/service-errors.log',
};

test('writes a launchd file with escaped values', () => {
  const plist = launchAgent(settings);
  assert.match(plist, /<array><string>\/Users\/a b\/node<\/string><string>\/x\/relay\.mjs<\/string>/);
  assert.match(plist, /<key>PATH<\/key><string>\/bin:\/a&amp;b<\/string>/);
});

test('writes a systemd file with quoted values', () => {
  const unit = systemdUnit({ ...settings, command: ['/a b/$node', 'run'] });
  assert.match(unit, /^ExecStart="\/a b\/\$\$node" "run"$/m);
  assert.match(unit, /^Environment="DATA_DIR=\/home\/50%%\/\$x\/\\"q\\""$/m);
});

test('does not call a Relay that crashes again and again "running"', () => {
  assert.equal(readLaunchdState('\tstate = running\n\truns = 1\n'), 'running');
  assert.equal(readLaunchdState('\tstate = spawn scheduled\n\tlast exit code = 1\n'), 'restarting');
  const states = ['active', 'activating', 'inactive', 'failed'].map((state) => readSystemdState(`${state}\n`));
  assert.deepEqual(states, ['running', 'restarting', 'stopped', 'stopped']);
});
