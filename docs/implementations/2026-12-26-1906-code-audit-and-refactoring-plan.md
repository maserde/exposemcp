# Code audit and refactoring plan

- **Date:** 2026-12-26 19:06 WIB
- **Status:** Accepted. All phases finished, see the [result](2026-12-26-2300-code-audit-result.md)
- **Scope:** All code at revision `3701af7`: Hub, Relay, shared code and dummy MCP
- Related: ENG-01 to ENG-16

The audit found real bugs, mostly in rare situations such as a restore, a failure or two changes at once. They were fixed first. Each phase was finished, tested, inspected (ENG-09) and committed before the next, and each bug got a test that fails without the fix. Phases R3 to R5 and R3b do not change what the user sees. The Hub folders moved later (ENG-18).

## Phases

### R1: secrets, restore and log delivery

Finished (`2a23a16`, `bcd8c20`).

| ID | Problem that was fixed |
|---|---|
| D-BUG-01 | The Relay could write secrets to its logs: values under 8 characters and complete MCP error responses. Now it logs only safe fields and masks variable values from 4 characters |
| C-BUG-01 | A `.sqlite` restore accepted a wrong encryption key. Saved settings are now read with the key before any file moves |
| B-BUG-02 | One undecryptable tool input stopped all Loki delivery. It is now skipped with a warning without content |
| B-BUG-03 | Two Loki setting changes at once left a second sender running. Changes now run one after the other |

### R1b: errors and messages per domain

Finished (`9f1aede`, `57bb21a`). All error codes, messages and log events are in one errors and one constants file per domain (ENG-14). No text, number or OpenAPI change.

### R2: other bugs

Finished (`c66cc2f`, `7246913`, `84134cc`, BE-73). All 14 bugs have tests. If a Relay restore is killed, a running Relay continues after 2 seconds with a warning, and the next restore names the marker file to delete.

| ID | Problem that was fixed |
|---|---|
| A-BUG-03 | Tool names over 200 characters were cut, so the wrong tool could be called |
| A-BUG-01 | A revoked API key could become active when two changes overlapped |
| A-BUG-02 | An older key change of a Relay could overwrite a newer one |
| C-BUG-02 | Concurrent `mcp-tool-groups allow` could lose a change. A change based on old data is refused |
| C-BUG-03 | A failed setup could mix old and new settings |
| C-BUG-05 | The CLI ignored unused options and reported success. Unknown options are refused |
| C-BUG-06, B-BUG-05 | Missing audit entries for an offline new Hub key, a Relay key change and a saved Cloudflare token when a later step fails |
| C-P1-04 | Two Relays with the same name at once gave an internal error, now `relay_name_taken` |
| B-BUG-04, B-BUG-06 | Wrong Cloudflare zone possible for a subdomain with its own zone. A check could save a tunnel name |
| D-BUG-02 | A running Relay could read a half-finished restore |
| D-BUG-03 | Each lost Hub connection left a small object in Relay memory |
| D-BUG-04 | After more than 100 Hub key changes, no Relay could connect. The Hub now sends only the newest 100 (BE-73) |

### R3: simpler and faster

Finished (`90b5441`, `e1f144c`, `96e8d33`). The API key check does 3 database reads instead of 6 to 8, repeated lookups are gone, MCP tool groups have their own repository (BE-29), shared rules and messages have one place, and GitHub also runs the database tests on PostgreSQL (BE-31). Hub and Relay 0.2.0 work with the new code in both directions.

### R3b: TypeScript conventions

Finished (`f2cf03f`, `9c6815c`, `d2b92f6`). The rules are ENG-15 and ENG-16. It also made these behavior changes: an API key without a valid expiry date is refused, a public address repair does not fail when its row disappears during the check, and a login token with a non-text user or client is refused. Four findings stay, because they need damaged data, a wrong answer of the own Hub or a library that throws an empty error.

### R4: types and names

Finished (`278f3e2`, `d1ca231`). All named functions have written types, and all data shapes in signatures have names. API, database and log names did not change.

### R5: named values and descriptions

Finished (`e8da75f`, `b76a261`, `080fc08`). Every named function has a description, and about 85 values got a name with the same value (ENG-12, ENG-14).

### R6: final check

Finished on 2026-12-26.

## Not changed

| Finding | Reason |
|---|---|
| B-BUG-01: after a lost answer, the Hub takes over a DNS record or WorkOS address with exactly the wanted name and values | Chosen in phase 3 so that a retry works. Risk: it is deleted later with the MCP |
| A-BUG-04: an approved client keeps its access when its person is added with a new email | The Hub cannot know this without asking WorkOS at each call. It belongs in the release notes |
| C-BUG-04: a restore during the start of the Hub | The Hub is already checked twice. A lock file has its own problems after a crash |
| Faster lists, larger inserts for MCP tool groups, fewer Relay reports | No measurement shows a need |
