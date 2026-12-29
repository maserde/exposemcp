import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatLogEntry } from './format-entry.ts';

test('formats one readable log line, sanitizes extra fields and omits the selected request ID', () => {
  assert.equal(
    formatLogEntry({
      time: '2026-12-29T00:00:00.000Z',
      level: 'info',
      service: 'relay',
      event: 'fixture',
      message: 'one\n\u001b[31mline\u001b[0m',
      requestId: 'not-displayed',
      'extra\tkey': 'extra\rvalue',
      context: { count: 2 },
    }),
    '2026-12-29T00:00:00.000Z  info  relay  fixture  one line  extra key=extra value  context={"count":2}',
  );
});
