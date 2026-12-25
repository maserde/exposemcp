# Engineering: repository, tests and commits

- **Date:** 2026-12-25 19:17 WIB
- **Scope:** How the code is organized, tested and committed
- **Supersedes:** none
- **Superseded by:** none

## Decisions

### ENG-06. One repository with npm workspaces

**Status:** Accepted

**Decision:** All parts are in one repository, in `app/`. Each part is an npm workspace in `packages/`: `hub`, `relay`, `launcher`, `host-runner` and `shared`. A package is added in the phase that needs it.

**Why:** The parts share the connection code and types. npm is already used, so no extra tool is needed.

### ENG-07. Tests use the test runner of Node.js

**Status:** Accepted

**Decision:** Automatic tests use `node:test` and `node:assert`.

**Why:** It is a built-in feature, so there is no extra dependency (ENG-02).

### ENG-08. Commit in phases, and only finished work

**Status:** Accepted

**Decision:** Work is committed in small steps that follow the order of their dependencies.

**Rules:**
- A commit contains only finished work: it builds, and its tests pass at that commit.
- Code that needs another part is committed after that part, never before.
- Commit messages contain no AI attribution.
