import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findDocProblems } from './find-doc-problems.ts';

test('finds broken links, duplicate decision IDs and superseded notes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'docs-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'docs/requirements'), { recursive: true });
  writeFileSync(join(root, 'README.md'), '[ok](docs/requirements/a.md#x) [web](https://example.com) `[code](no.md)`\n');
  writeFileSync(join(root, 'docs/requirements/a.md'), '### BE-01. First\n\n[gone](missing.md)\n');
  writeFileSync(join(root, 'docs/requirements/b.md'), '### BE-01. Again\n\n> **Superseded by BE-02:** new.\n');

  assert.deepEqual(findDocProblems(root), [
    'docs/requirements/a.md: broken link "missing.md"',
    'docs/requirements/b.md: superseded note. Write only what is true now (AGENTS.md)',
    'docs/requirements/b.md: decision ID BE-01 is already used in docs/requirements/a.md',
  ]);
});
