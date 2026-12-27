import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const MARKDOWN_FILES = ['*.md', 'docs/**/*.md'];
const DOCS_FOLDER = 'docs/';
const DECISIONS_FOLDER = 'docs/requirements/';
const CODE = /^```[\s\S]*?^```|`[^`\n]*`/gm;
const LINK_TARGET = /]\(([^)\s]+)\)/g;
const EXTERNAL_TARGET = /^(?:[a-z]+:|#)/i;
const DECISION_HEADING = /^#{2,4} ((?:BE|FE|INF)-\d+)\./gm;
const SUPERSEDED_NOTE = /^\s*>\s*\*\*Superseded by|partly superseded/m;

/** Lists the relative links of a document that point to no file. */
function findBrokenLinks(root: string, file: string, text: string): string[] {
  const problems: string[] = [];
  for (const [, target = ''] of text.replace(CODE, '').matchAll(LINK_TARGET)) {
    if (EXTERNAL_TARGET.test(target)) {
      continue;
    }
    const path = target.split('#')[0] ?? '';
    if (!existsSync(resolve(root, dirname(file), path))) {
      problems.push(`${file}: broken link "${target}"`);
    }
  }
  return problems;
}

/** Lists the broken links, duplicate decision IDs and superseded notes of the documents under a folder. */
export function findDocProblems(root: string): string[] {
  const problems: string[] = [];
  const decisionFiles = new Map<string, string>();
  for (const file of globSync(MARKDOWN_FILES, { cwd: root }).sort()) {
    const text = readFileSync(join(root, file), 'utf8');
    problems.push(...findBrokenLinks(root, file, text));
    const isDoc = file.startsWith(DOCS_FOLDER);
    if (isDoc && SUPERSEDED_NOTE.test(text)) {
      problems.push(`${file}: superseded note. Write only what is true now (AGENTS.md)`);
    }
    if (!file.startsWith(DECISIONS_FOLDER)) {
      continue;
    }
    for (const [, id = ''] of text.matchAll(DECISION_HEADING)) {
      const firstFile = decisionFiles.get(id);
      if (firstFile) {
        problems.push(`${file}: decision ID ${id} is already used in ${firstFile}`);
      }
      decisionFiles.set(id, file);
    }
  }
  return problems;
}
