# Code audit and refactoring plan

- **Date:** 2026-12-26 19:06 WIB
- **Status:** Accepted
- **Scope:** All code at revision `3701af7`: Hub, Relay, shared code and dummy MCP
- **Superseded by:** [2026-12-27-0900-engineering-project-structure.md](../requirements/2026-12-27-0900-engineering-project-structure.md) (two statements about folders)
- **Based on:** ENG-01 to ENG-10, and ENG-12 and ENG-13 in [2026-12-26-1909-engineering-code-quality.md](../requirements/2026-12-26-1909-engineering-code-quality.md)

## Result of the audit

The structure is good and no folder needs to move. There are real bugs, mostly in rare situations such as a restore, a failure or two changes at the same time. They are fixed first.

> **Superseded by ENG-18 (2026-12-27):** Folders of the Hub do move, because a later audit found folders that import each other and too many topics in `access/`.

The audit read the code in four parts. "Reproduced" means that a small program with fake data showed the problem. "Read" means that the code clearly allows it.

## Phases

Each phase is finished, tested, inspected (ENG-09) and committed before the next one starts. Every bug gets a test that fails without the fix. Phases R3 to R5, with R3b, do not change what the user sees.

### R1: secrets, restore and log delivery

**Finished on 2026-12-26** in `2a23a16` and `bcd8c20`. All four bugs have tests that fail without the fix.

| ID | Problem | Checked | Fix |
|---|---|---|---|
| D-BUG-01 | The Relay can write secrets to its logs: configured values with fewer than 8 characters, and the complete error response of an MCP after a failed tool call | Reproduced | Log only safe fields of an error. Mask values that come from a variable, such as `${TOKEN}`, from 4 characters |
| C-BUG-01 | The restore of a `.sqlite` backup accepts a wrong encryption key. After it, the login and the integrations do not work | Reproduced | Read the saved settings with the key before any file is moved |
| B-BUG-02 | One tool input that cannot be decrypted stops all log delivery to Loki, for example after a restore with another key | Reproduced | Skip this entry, and log a warning without its content |
| B-BUG-03 | Two changes of the Loki settings at the same time leave a second sender running, also after the settings are deleted | Reproduced | Run the changes one after the other |

### R1b: errors and messages per domain

Added on 2026-12-26 for ENG-14 in [2026-12-26-1929-engineering-errors-and-messages.md](../requirements/2026-12-26-1929-engineering-errors-and-messages.md). All error codes, messages and log events move into one errors file and one constants file per domain. Nothing changes for users, clients and logs. It comes before R2, so that the fixes there already use the final places.

**Finished on 2026-12-26** in `9f1aede` (Relay and shared code) and `57bb21a` (Hub). A comparison of all texts and numbers in the code found none that was lost, changed or new. The OpenAPI document is identical.

### R2: other bugs

**Finished on 2026-12-26** in `c66cc2f`, `7246913`, `84134cc` and the commit for BE-73. All 14 bugs have tests that fail without the fix. If a Relay restore is killed, a running Relay continues after 2 seconds with a warning, and the next restore names the marker file to delete.

| ID | Problem | Checked | Fix |
|---|---|---|---|
| A-BUG-03 | Tool names with more than 200 characters are cut, so the wrong tool can be called | Read | Use the full name for the call, and the short one only for logs |
| A-BUG-01 | A revoked API key can become active again when two changes overlap | Read | Check the rule while saving |
| A-BUG-02 | An older key change of a Relay can overwrite a newer one | Read | Save only if the checked key is still the current one |
| C-BUG-02 | Two `access-groups allow` commands at the same time can lose one change | Read | The Hub refuses a change that is based on old data |
| C-BUG-03 | If the setup fails between two saves, old and new settings are mixed | Read | Save both together |
| C-BUG-05 | The CLI ignores options that a command does not use, and still reports success | Read | Each command names its options, and others are refused |
| C-BUG-06, B-BUG-05 | Missing in the audit log: a new Hub key made offline, a key change of a Relay, and a saved Cloudflare token when a later step fails (BE-11, BE-27) | Read | Record each saved change once |
| C-P1-04 | Two Relays created with the same name at the same time give an internal error | Read | Answer `relay_name_taken` |
| B-BUG-04, B-BUG-06 | The wrong Cloudflare zone is possible for a subdomain with its own zone. Checking the addresses can save a tunnel name | Read | Remember the zone per hostname. A check only reads |
| D-BUG-02 | A running Relay can read a restore that is only half finished | Read | The Relay waits for the end of the restore |
| D-BUG-03 | Each lost connection to the Hub leaves a small object in the memory of the Relay | Read | Remove it after each attempt |
| D-BUG-04 | After more than 100 key changes of the Hub, no Relay can connect | Reproduced | Refuse the change at the limit, and explain the way with a new pairing |

> **Superseded by BE-73 (2026-12-26):** For D-BUG-04, the Hub sends only the newest 100 key changes, see [2026-12-26-2115-backend-hub-key-changes.md](../requirements/2026-12-26-2115-backend-hub-key-changes.md).

### R3: simpler and faster

**Finished on 2026-12-26** in `90b5441`, `e1f144c` and `96e8d33`. The errors of a tool call already had one place after R1b. A Hub and a Relay of version 0.2.0 work with the new code, in both directions. The PostgreSQL tests in GitHub run for the first time after the next push.

- The check of an API key reads only what it needs: 3 instead of 6 to 8 database reads.
- The check of public addresses finds one resource directly, instead of reading the full list each time.
- `hub users show` and a key change of the Hub stop searching the same lists again and again.
- The database code of access groups moves to its own repository file, as for users and credentials (BE-29).
- One place each for: the address of an MCP, the path and messages between Hub and Relay, the name rule, and the errors of a tool call.
- The dummy MCP gets an official export for tests.
- GitHub also runs the database tests on PostgreSQL (BE-31). Today they run only by hand.

### R3b: TypeScript conventions

Added on 2026-12-26 at the owner's request. It comes before R4, because its rules decide how R4 writes types.

1. **Audit, without changes:** compare the code with TypeScript conventions and best practices. Each finding needs a place in the code and a reason (ENG-13). It covers:
   - class members: `private` instead of `#name` (ENG-15 in [2026-12-26-2130-engineering-typescript-conventions.md](../requirements/2026-12-26-2130-engineering-typescript-conventions.md)), `readonly`, and that no object with a secret is logged as a whole
   - type casts, `!`, `unknown` at the borders of the program, and narrowing instead of casts
   - `interface` or `type`, unions, generics, `satisfies`, and type-only imports
   - stricter compiler options and Biome rules. An option is turned on only if its findings are real problems
2. **Rules:** the owner confirms the conventions. They are recorded as an engineering decision and checked by the compiler or Biome where possible.
3. **Changes:** fix the findings. Types and names that R4 changes anyway are fixed there, so no line changes twice.

**Finished on 2026-12-26** in `f2cf03f`, `9c6815c` and `d2b92f6`. The rules are ENG-16. The audit found no logged object of a class. It led to these changes:
- An API key without a valid expiry date is refused.
- A repair of a public address does not fail if its saved row disappears during the check.
- A login token is refused if its user or client is not a text.
- `#name` becomes `private`. In `HubIdentityStore`, `McpRegistry`, `McpConnection` and `McpSession`, one private member gets a new name first, because a public member already has it. A test with false secrets checks that they do not reach the logs.

Four findings stay as they are, because no real case was found: they need damaged data in the own database, a wrong answer of the own Hub, or a library that throws an empty error.

First measurement: 36 of the 38 classes with private members use `#name` for private members, and `AuditLog` and `LogFollower` use the keyword `private`. No `any`, `enum` or `namespace` exists outside of tests. `noImplicitOverride`, `noImplicitReturns` and `noFallthroughCasesInSwitch` report nothing, so they can be turned on without a change. `exactOptionalPropertyTypes` reports 24 places.

### R4: types and names

**Finished on 2026-12-26** in `278f3e2` and `d1ca231`. In the code and in the tests, no named function is left without written types, and no data shape in a signature is left without a name. Seven internal names changed, only in the Hub.

- 127 of 603 named functions have no written return type, and 44 parameters have no written type.
- 25 inline shapes get a name, such as `CreateApiKeyInput`.
- The CLI gets the correct types for the answers of the API.
- Unclear internal names change, for example `configured` to `hasCredentialMcpGrant`. API, database and log names stay the same.

### R5: named values and descriptions

**Finished on 2026-12-26** in `e8da75f`, `b76a261` and `080fc08`. Every named function has a description. About 85 values got a name, and no value changed.

- 333 of 603 named functions get a description in one sentence.
- Limits, times, sizes and file rights that have no name yet get one with their unit, in the constants file of their domain (ENG-14).
- The rules of ENG-12 are in `AGENTS.md` since 2026-12-26. If Biome can check a rule, it is turned on.

  > **Superseded by ENG-21 (2026-12-27):** All engineering standards are in [ENGINEERING.md](../../ENGINEERING.md).

### R6: final check

**Finished on 2026-12-26.** The result is in [2026-12-26-2300-code-audit-result.md](2026-12-26-2300-code-audit-result.md).

Count again, repeat the speed measurements of phases 7 and 8, test an update from 0.2.0 in the Docker image, and write the result. Phase 9 starts after this.

## Not changed

| Finding | Reason |
|---|---|
| B-BUG-01: after a lost answer, the Hub takes over a DNS record or WorkOS address that has exactly the wanted name and values | Chosen in phase 3, so that a retry works. Such an entry already does what the Hub needs. Risk: it is deleted later with the MCP |
| A-BUG-04: an approved client keeps its access when its person is added with a new email | The Hub cannot know this without asking WorkOS at each call. It goes into the release notes |
| C-BUG-04: a restore during the start of the Hub | The Hub is checked twice already. A lock file adds its own problems after a crash |
| Faster lists, larger inserts for access groups, fewer reports from the Relay | No measurement shows a need at the size of this project |
| Moving folders | The current structure is clear |

> **Superseded by ENG-18 (2026-12-27):** The last row is no longer true. The Hub gets feature modules, see [2026-12-27-0900-engineering-project-structure.md](../requirements/2026-12-27-0900-engineering-project-structure.md).
