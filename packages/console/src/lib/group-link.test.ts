import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkToolName, longNames, nameError, repeated } from './group-link.ts';

test('a prefix follows the rules of an MCP name and never contains an underscore', () => {
  const message = 'Use 1 to 40 lowercase letters, numbers or dashes.';
  for (const name of ['a', 'home-assistant', 'a'.repeat(40)]) {
    assert.equal(nameError(name), '');
  }
  for (const name of ['', 'my_db', 'DB', '-db', 'db-', 'a'.repeat(41)]) {
    assert.equal(nameError(name), message);
  }
});

test('each repeated prefix is found once', () => {
  assert.deepEqual(repeated(['db', 'time', 'db', 'db']), ['db']);
  assert.deepEqual(repeated(['db', 'time']), []);
});

test('only tool names with more than 64 characters are too long', () => {
  const fits = linkToolName('db', 'q'.repeat(61));
  const tooLong = linkToolName('db', 'q'.repeat(62));
  assert.equal(fits.length, 64);
  assert.deepEqual(longNames([fits, tooLong]), [tooLong]);
});
