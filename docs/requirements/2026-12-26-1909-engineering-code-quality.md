# Engineering: code quality rules

- **Date:** 2026-12-26 19:09 WIB
- **Scope:** All code in this project
- **Related:** ENG-01, ENG-04, ENG-05, ENG-14

## Decisions

### ENG-12. Named values, written types and descriptions

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** a developer can understand and change a rule without reading all code around it.

**Reasons for single rules:**
- A name that only repeats the value is not allowed, because the reader looks at a second place and learns nothing.
- Small inline callbacks need no written types. This concerned 568 places. TypeScript already checks these types, and the code would become longer.
- Tests keep plain expected values, because a test that uses the constant of the code cannot find a wrong constant.

### ENG-13. A refactoring needs a reason in the code

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).
