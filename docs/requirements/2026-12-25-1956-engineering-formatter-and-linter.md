# Engineering: formatter and linter

- **Date:** 2026-12-25 19:56 WIB
- **Scope:** All code in this project
- **Supersedes:** none. Extends ENG-01 in [2026-12-25-1837-engineering-principles.md](2026-12-25-1837-engineering-principles.md) and ENG-09 in [2026-12-25-1953-engineering-code-inspection.md](2026-12-25-1953-engineering-code-inspection.md)
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Context

Several people and AI agents write code here. Without a formatter, each one uses a different style, for example whole blocks on one line.

## Decision

### ENG-10. Biome formats and checks all code

**Status:** Accepted

**Decision:** Biome is the formatter and the linter. The rules are in `biome.json`.

| Command | Does |
|---|---|
| `npm run format` | Formats the code and applies fixes |
| `npm run check` | Fails when types, formatting or lint rules are not right |

**Rules:**
- Every author, person or agent, runs `npm run format` and `npm run check` before a commit.
- Every `if`, `else` and loop has curly braces, and each statement is on its own line.
- Lines have at most 120 characters.
- A rule is turned off only in `biome.json` or with a comment that gives the reason.

**Why Biome (versions checked 2026-12-25):**
- One tool does both jobs, so formatter and linter rules cannot conflict.
- It works with our TypeScript 7. `typescript-eslint` 8.77.0 supports only versions below 6.1.
- It finds promises without `await`, which are a common cause of hidden errors.

**Alternative rejected:** ESLint with Prettier. It needs more packages, and does not support our TypeScript version.
