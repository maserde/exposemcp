# Engineering: import alias

- **Date:** 2026-12-27 09:43 WIB
- **Scope:** How files of this project import each other, in all packages
- **Supersedes:** none. Extends ENG-18 in [2026-12-27-0900-engineering-project-structure.md](2026-12-27-0900-engineering-project-structure.md)
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decision

### ENG-19. Imports from other folders use the name of the package

**Status:** Accepted

**Decision:** A file imports another folder with the name of its package, which stands for the `src` folder. A file in the same folder is imported with `./`. Relative imports of other folders, such as `../http/problem.ts` or `./http/problem.ts`, are not used.

```ts
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { mcpErrors } from './mcps-errors.ts';
```

**Rules:**
- Each `package.json` has the line `"./*": "./src/*"` in `exports`. There is no other configuration and no own code.
- Between packages, code imports only the main file of `@exposemcp/shared`. The Hub never imports the Relay, and the Relay never imports the Hub. Tests may do it.
- `npm run check` refuses relative imports of other folders, and wrong packages. The import directions of ENG-18 are checked for the alias too. All rules are in `biome-import-rules.json`.
- Paths of files that are not imports, such as `new URL('../main.ts', import.meta.url)`, stay relative.

**Why:** The owner wants an alias with `@` for the `src` folder of each project. Node runs the TypeScript directly, so Node itself must understand the alias. It understands the own name of a package without extra code. The import also shows which project a file belongs to.

**Alternatives rejected:**
- `@/http/problem.ts`: shorter and known from frontend projects, but Node cannot find it. It needs own loader code at every start: Hub, CLI, tests and Docker.
- `#src/http/problem.ts`: also built into Node, but it starts with `#`, and it cannot name another project.
- `paths` in `tsconfig.json`: only TypeScript understands it. Node ignores it.

**Consequences and risks:**
- **Medium:** the alias makes it easy to import the Relay in the Hub. That would work in development and fail in the Docker image, which does not contain the Relay. The check above prevents it.
- **Low:** the published Relay has the `exports` line, but not the `src` folder. Nobody imports the Relay as a library. Its program is one file without imports of this kind.
- **Low:** a copy of `src` without its `package.json` does not start.

**Checked on 2026-12-27:** all tests, the type check, the built Relay after an installation from its npm package, the Docker image of the Hub with its health check and its CLI, and WebStorm.
