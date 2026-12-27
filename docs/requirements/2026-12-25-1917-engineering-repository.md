# Engineering: repository, tests and commits

- **Date:** 2026-12-25 19:17 WIB
- **Scope:** How the code is organized, tested and committed

The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

## Decisions

### ENG-06. One repository with npm workspaces

**Status:** Accepted

**Why:** the parts share the connection code and types. npm is already used, so no extra tool is needed.

### ENG-07. Tests use the test runner of Node.js

**Status:** Accepted

**Why:** it is a built-in feature, so there is no extra dependency (ENG-02).

### ENG-08. Commit in phases, and only finished work

**Status:** Accepted
