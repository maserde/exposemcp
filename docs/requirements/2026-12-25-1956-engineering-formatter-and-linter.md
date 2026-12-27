# Engineering: formatter and linter

- **Date:** 2026-12-25 19:56 WIB
- **Scope:** All code in this project
- **Related:** ENG-01, ENG-09

## Decision

### ENG-10. Biome formats and checks all code

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why a formatter:** several people and AI agents write code here. Without one, each uses a different style.

**Why Biome (versions checked 2026-12-25):**
- One tool does both jobs, so formatter and linter rules cannot conflict.
- It works with our TypeScript 7. `typescript-eslint` 8.77.0 supports only versions below 6.1.
- It finds promises without `await`, which are a common cause of hidden errors.

**Alternative rejected:** ESLint with Prettier. It needs more packages, and does not support our TypeScript version.
