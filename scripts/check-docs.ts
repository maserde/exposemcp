import { fileURLToPath } from 'node:url';
import { findDocProblems } from './find-doc-problems.ts';

const problems = findDocProblems(fileURLToPath(new URL('..', import.meta.url)));
for (const problem of problems) {
  console.error(problem);
}
process.exitCode = problems.length === 0 ? 0 : 1;
