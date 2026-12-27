# Engineering: code quality rules

- **Date:** 2026-12-26 19:09 WIB
- **Scope:** All code in this project. The existing code follows in the phases of the [refactoring plan](../implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md)
- **Supersedes:** none. Extends ENG-01, ENG-04 and ENG-05
- **Superseded by:** [2026-12-26-1929-engineering-errors-and-messages.md](2026-12-26-1929-engineering-errors-and-messages.md) (parts of ENG-12)
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decisions

### ENG-12. Named values, written types and descriptions

**Status:** Accepted, partly superseded by ENG-14

**Decision:**
- **Named values:** a text or number with a business, technical or protocol meaning has a name, with its unit when it has one. The name is next to the code that owns the value. There is no global file with constants. Values in the API, the database and the logs do not change.
  > **Superseded by ENG-14 (2026-12-26):** The name is in the `errors` or `constants` file of its domain, not next to the code.
- **Written types:** parameters and return values have a written type. Structured data has a named type that says what it is, such as `CreateApiKeyInput`. Unknown input from outside is checked before it is used.
- **Descriptions:** each named function and method has one short sentence that says what it does, also private ones. Comments inside a function only explain a reason that the code cannot show.

**When a value needs a name (Accepted 2026-12-26):**

| Value | Name? | Example |
|---|---|---|
| Its meaning is not clear from the value itself | Yes | `4` becomes `MIN_VARIABLE_SECRET_CHARS` |
| It is used in more than one place and must stay the same | Yes, one name next to its owner | the path between Hub and Relay |
| A limit, time, size, file right or code of another system | Yes | `RETRY_LIMIT`, `'23505'` |
| Text that explains itself and is used once | No | `event: 'tool_call_failed'` |
| Text that TypeScript checks against a named type, and standard HTTP numbers | No | `status === 'active'`, `404` |

> **Superseded by ENG-14 (2026-12-26):** Error codes, error messages and log events are always in the files of their domain, also when they are used once.

A name that only repeats the value, such as `ERROR_LEVEL = 'error'`, is not allowed. The reader has to look at a second place and learns nothing.

**Why:** A developer can understand and change a rule without reading all code around it.

**Other exceptions:**

| Exception | Status | Why |
|---|---|---|
| Small inline callbacks, such as `users.map((user) => user.id)`, need no written types. Named functions, methods and exported functions always need them | Accepted 2026-12-26 | It concerns 568 places. TypeScript already knows and checks these types, and the code becomes longer |
| Tests need no descriptions, because their title says what they check. They keep all expected values as plain values, also limits and paths. Shared test helpers in the `testing/` folders need a description | Accepted 2026-12-26 | A test that uses the constant of the code cannot find a wrong constant |

### ENG-13. A refactoring needs a reason in the code

**Status:** Accepted

**Decision:** A refactoring solves a problem that can be shown in the code. It is the smallest change that solves it, and it does not change what users, clients and stored data see.

- **KISS, DRY and YAGNI:** first remove work, then think about a cache or a new layer. One rule has one owner. Similar code with different reasons to change stays separate.
- **SOLID and separation of concerns:** split code only when it has different reasons to change, or when a detail of storage or a vendor decides a business rule.
- **Performance:** compare the cost before and after with the same data. Without a measurement, nobody claims that something is faster.
- **When two principles conflict:** correct and compatible behavior comes first. If both ways are equally good, the current code stays.
