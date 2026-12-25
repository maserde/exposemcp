import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchAgent, systemdUnit } from './login-service.ts';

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
