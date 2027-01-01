import { createRequire } from 'node:module';
import { run } from 'vue-tsc';

// vue-tsc cannot run on TypeScript 7 of the repository yet. This package has its own TypeScript 5 for it.
run(createRequire(import.meta.url).resolve('typescript/lib/tsc'));
