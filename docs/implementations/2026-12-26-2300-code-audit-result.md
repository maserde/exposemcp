# Result: code audit and refactoring (phases R1 to R6)

- **Date:** 2026-12-26 23:00 WIB
- **Status:** Finished. Released with 0.3.0
- **Plan:** [2026-12-26-1906-code-audit-and-refactoring-plan.md](2026-12-26-1906-code-audit-and-refactoring-plan.md)

All 21 bugs (18 from the audit, 3 from the TypeScript audit) are fixed with tests, plus one small bug found in R5 (`hub tools review --json` returned the state from before the review). The API document did not change from R3 to R6.

| Code without tests | Before | Now |
|---|---|---|
| Named functions without written return type | 127 | 0 |
| Parameters without written type | 44 | 0 |
| Unnamed data shapes in signatures | 25 | 0 |
| Named functions without description | 333 | 0 |
| Private members with `#name` | 179 | 0 |
| Numbers without a name (before and after R5) | 108 | 24, all allowed by ENG-12 |
| Lines of TypeScript | 12,254 | 15,205 |

Constructors and methods described in their interface have no own description.

## Checks

All passed: Hub tests 185/185 (SQLite, database tests also PostgreSQL 17, one PostgreSQL-only test skipped on SQLite), other packages 98/98, identical values after R5, update from 0.2.0 with a hard kill in the Docker image, and Hub and Relay 0.2.0 against the new code in both directions.

**Access check** (100 users, 20 groups, 500 tools, median):

| | API key | Client of a listed user |
|---|---|---|
| 0.2.0 | 0.18 ms | 0.16 ms |
| Before refactoring | 0.30 ms | 0.22 ms |
| After | 0.20 ms | 0.21 ms |

Activity speed with 500,000 rows did not change (save 0.03 ms, newest 50 in 0.06 ms, slowest filter 8 ms).

## Changes from the plan

- R1b, R3b and ENG-14 to ENG-16 were added on the owner's request.
- Biome reports a function without a written return type (`useExplicitReturnType`) outside tests. A review checks descriptions.
- `noMagicNumbers` stays off (109 places, mostly correct), and `exactOptionalPropertyTypes` stays off (24 places, no defect).

## Good to know

- Not fixed on purpose: the "Not changed" list of the plan, and four findings of R3b.
- `relay status` shows "stopped" also when the service manager cannot be asked.

WebStorm (ENG-09): only SQL texts without a data source, local `http` addresses, deprecated MCP SDK classes for older MCPs and clients, "missing await" where intended, and two similar test setups.

**Not tested:** real AI apps and a real WorkOS account with this version.
