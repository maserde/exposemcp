# Engineering: import alias

- **Date:** 2026-12-27 09:43 WIB
- **Scope:** How files of this project import each other, in all packages
- **Related:** ENG-18

## Decision

### ENG-19. Imports from other folders use the name of the package

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** the owner wants an alias with `@` for the `src` folder of each project. Node runs the TypeScript directly, so Node itself must understand the alias. It understands the own name of a package without extra code. The import also shows which project a file belongs to.

**Alternatives rejected:**
- `@/http/problem.ts`: shorter and known from frontend projects, but Node cannot find it. It needs own loader code at every start: Hub, CLI, tests and Docker.
- `#src/http/problem.ts`: also built into Node, but it cannot name another project.
- `paths` in `tsconfig.json`: only TypeScript understands it. Node ignores it.

**Risks:**
- **Medium:** the alias makes it easy to import the Relay in the Hub. That would work in development and fail in the Docker image, which does not contain the Relay. `npm run check` prevents it.
- **Low:** the published Relay has the `exports` line, but not the `src` folder. Nobody imports the Relay as a library.
- **Low:** a copy of `src` without its `package.json` does not start.
