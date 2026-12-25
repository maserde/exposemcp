import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitLines } from './line-splitter.ts';

test('splits only at line breaks, also when a character arrives in two parts', () => {
  const lines: string[] = [];
  const write = splitLines((line) => lines.push(line), 100);
  const bytes = Buffer.from('one\r\n\ntwo é\u2028 end\nrest');
  for (const byte of bytes) {
    write(Buffer.from([byte]));
  }
  assert.deepEqual(lines, ['one', 'two é\u2028 end']);
});

test('refuses a line that is too long, even without a line break', () => {
  const write = splitLines(() => {}, 10);
  write(Buffer.from('12345\n12345'));
  assert.throws(() => write(Buffer.from('678901')), /more than 10 bytes/);
});
