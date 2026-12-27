# Result: project structure (phases S1 to S6)

- **Date:** 2026-12-27 09:45 WIB
- **Status:** Finished. Released with 0.4.1
- **Plan:** [2026-12-27-0900-project-structure-plan.md](2026-12-27-0900-project-structure-plan.md), ENG-18 and ENG-19

Nothing changes for users, clients and stored data.

| Hub without tests | Before (`368ba46`) | Now |
|---|---|---|
| Folder pairs that import each other (with types / at runtime) | 18 / 7 | 0 / 0 |
| `access/` | 32 files | Gone, 8 modules |
| Files with rules that contain queries | 1 | 0 |
| Relative imports of other folders (all packages, with tests) | 511 | 0 |
| Import directions | Not checked | Checked by `npm run check` |

## Checks

All passed: 305 tests (1 skipped) with PostgreSQL 17, identical OpenAPI document (36 paths, 108 routes), identical codes, messages and log events (only four names inside types differ), 307 import rule tests, Relay build and start from its npm package, and Docker image (`/health` and CLI). WebStorm shows only older findings.

## Open

- Other open branches with Hub changes will get conflicts.
- `credential-repository.ts` is still large.
