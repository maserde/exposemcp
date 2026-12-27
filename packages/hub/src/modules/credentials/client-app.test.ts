import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRemember } from './client-app.ts';

test('an app can be remembered only by public https addresses', () => {
  assert.ok(canRemember(['https://claude.ai/callback']));
  for (const uri of [
    'http://claude.ai/',
    'https://localhost/',
    'https://a.localhost/',
    'https://127.0.0.1:9/',
    'https://[::1]/',
    'cursor://login',
    'nonsense',
  ]) {
    assert.ok(!canRemember(['https://claude.ai/callback', uri]), uri);
  }
  assert.ok(!canRemember([]));
});
