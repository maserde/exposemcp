# Result: code audit and refactoring (phases R1 to R6)

- **Date:** 2026-12-26 23:00 WIB
- **Status:** Finished, not released yet
- **Based on:** [2026-12-26-1906-code-audit-and-refactoring-plan.md](2026-12-26-1906-code-audit-and-refactoring-plan.md), ENG-12 to ENG-16

## Result

The audit found 18 bugs, and the TypeScript audit 3 more. All 21 are fixed, each with a test that fails without the fix. One more small bug was found and fixed in R5. The API document did not change from R3 to R6.

| In the code, without tests | Before | Now |
|---|---|---|
| Named functions without a written return type | 127 | 0 |
| Parameters of named functions without a written type | 44 | 0 |
| Data shapes in a signature without a name | 25 | 0 |
| Named functions without a description | 333 | 0 |
| Private members with `#name` | 179 | 0 |
| Places with a number without a name, counted before and after R5 | 108 | 24, all allowed by ENG-12 |
| Lines of TypeScript | 12,254 | 15,205 |

The code has more lines, because it now has written types, descriptions, and own files for errors and constants (ENG-14).

Constructors, and methods that are described in their interface, have no own description.

## Checks

| Check | Result |
|---|---|
| Hub tests on SQLite, and the database tests also on PostgreSQL 17 | 185 of 185 pass. One more test is only for PostgreSQL and is skipped on SQLite |
| Tests of the other packages | 98 of 98 pass |
| Named values (R5): the complete programs with every constant replaced by its value | Same values as before |
| Descriptions (R5): the code without comments | Identical |
| Update of a Hub with version 0.2.0, and a hard kill, in the Docker image | Works. Users, clients, an API key, MCPs, Relays and the key files stay the same. The Hub made a backup first |
| Hub and Relay of version 0.2.0 with the new code, in both directions (R3) | Work |

## Speed

Measured in the Docker images, one after the other.

**Complete access check of a request,** with 100 users, 20 groups and 500 tools. Median of 6,000 checks, the middle one of three runs:

| | API key | Client of a listed user |
|---|---|---|
| 0.2.0 | 0.18 ms | 0.16 ms |
| Before the refactoring (`3701af7`) | 0.30 ms | 0.22 ms |
| Now | 0.20 ms | 0.21 ms |

The check of an API key is faster, because it reads less from the database (R3). It now also covers access groups and the last use, which 0.2.0 did not have.

**Activity with 500,000 rows:** no difference before and after the refactoring. Saving a row takes 0.03 ms, the newest 50 take 0.06 ms, and the slowest measured filter takes 8 ms.

## Changes from the plan

- R1b, R3b and ENG-14 to ENG-16 were added on the owner's request.
- Biome now reports a function without a written return type (`useExplicitReturnType`), outside of tests. It has no rule for descriptions, so a review checks them. A ban of every number without a name (`noMagicNumbers`) stays off, because it still reports 109 places, and most of them are correct.
- `exactOptionalPropertyTypes` stays off. It still reports 24 places, and the audit found no defect behind them.

## Problems found in R5

| Problem | Solution |
|---|---|
| `hub tools review --json` returned the state from before the review | It returns the new state. The review itself was always saved correctly |

## Good to know

- Not fixed on purpose: the list "Not changed" in the plan, and four findings of R3b that need damaged data or a wrong answer of the own Hub.
- `relay status` shows "stopped" also when the service manager of the computer cannot be asked. This is not new.

## WebStorm inspection (ENG-09)

All changed files were inspected. These findings stay:

- SQL texts without a data source in WebStorm, `http` addresses for local use and tests, and deprecated classes of the MCP SDK that older MCPs and clients still need.
- "Missing await" where the promise is awaited later or the call returns none, and two similar test setups.

**Not tested:** the PostgreSQL tests on GitHub, which run for the first time after the next push, and real AI apps and a real WorkOS account with this version (phase 10).
