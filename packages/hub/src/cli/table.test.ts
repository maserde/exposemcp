import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { table } from './command.ts';

test('pipe output keeps its tabs, null placeholder and cleaned cells without headers', () => {
  assert.equal(
    table(['Name', 'ID', 'Uses'], [['line\n\u001b[31mred\u001b[0m\tend', null, 0]], 'Empty', {}),
    'line red end\t-\t0',
  );
});

test('a wide terminal aligns headers and rows, including an exact fit', () => {
  for (const columns of [80, 17]) {
    assert.equal(
      table(
        ['Name', 'Status', 'ID'],
        [
          ['time', 'on', 1],
          ['clock', 'online', 2],
        ],
        'Empty',
        { isTTY: true, columns },
      ),
      'NAME   STATUS  ID\ntime   on      1\nclock  online  2',
    );
  }
});

test('a terminal one column too narrow prints full values in separate blocks', () => {
  assert.equal(
    table(
      ['Name', 'Status', 'ID'],
      [
        ['time', 'on', 1],
        ['clock', 'online', 2],
      ],
      'Empty',
      {
        isTTY: true,
        columns: 16,
      },
    ),
    'time\n  Status: on\n  ID:     1\n\nclock\n  Status: online\n  ID:     2',
  );
});

test('missing or zero terminal width falls back to 80 columns', () => {
  for (const output of [{ isTTY: true }, { isTTY: true, columns: 0 }]) {
    assert.equal(
      table(['ID', 'Value'], [['x', '0'.repeat(76)]], 'Empty', output),
      'ID  VALUE\nx   0000000000000000000000000000000000000000000000000000000000000000000000000000',
    );
    assert.equal(
      table(['ID', 'Value'], [['x', '0'.repeat(77)]], 'Empty', output),
      'x\n  Value: 00000000000000000000000000000000000000000000000000000000000000000000000000000',
    );
  }
});

test('empty output is unchanged and trailing padding is omitted', () => {
  for (const output of [{}, { isTTY: true, columns: 80 }, { isTTY: true, columns: 1 }]) {
    assert.equal(table(['Name', 'Error'], [], 'Nothing to show.', output), 'Nothing to show.');
  }
  assert.equal(
    table(['Name', 'Error'], [['t\nime', '']], 'Empty', { isTTY: true, columns: 80 }),
    'NAME   ERROR\nt ime',
  );
  assert.equal(table(['Name', 'Error'], [['time', '']], 'Empty', { isTTY: true, columns: 1 }), 'time\n  Error:');
});

test('roles actions renders both terminal formats and writes only JSON with --json', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-table-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const cli = fileURLToPath(new URL('./main.ts', import.meta.url));
  for (const columns of [200, 24]) {
    const ttyStub = `data:text/javascript,${encodeURIComponent(`
      Object.defineProperties(process.stdout, { isTTY: { value: true }, columns: { value: ${columns} } });
    `)}`;
    const args = ['--import', ttyStub, cli, 'roles', 'actions'];
    const options = { encoding: 'utf8', env: { ...process.env, DATA_DIR: dir } } as const;
    const text = spawnSync(process.execPath, args, options);
    assert.equal(text.status, 0, text.stderr);
    assert.equal(text.stderr, '');
    assert.match(text.stdout, columns === 200 ? /^ACTION +DESCRIPTION +INCLUDES\n/ : /^relays.read\n {2}Description:/);
    const json = spawnSync(process.execPath, [...args, '--json'], options);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(json.stderr, '');
    assert.deepEqual(JSON.parse(json.stdout)['relays.read'], { description: 'Read Relays', includes: [] });
    t.diagnostic(`${columns} columns\n${text.stdout.split('\n').slice(0, 10).join('\n')}`);
  }
});
