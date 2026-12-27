# Engineering: errors and messages per domain

- **Date:** 2026-12-26 19:29 WIB
- **Scope:** Error codes, error messages, log events and other named values in all packages
- **Supersedes:** parts of ENG-12 in [2026-12-26-1909-engineering-code-quality.md](2026-12-26-1909-engineering-code-quality.md)
- **Superseded by:** [2026-12-27-0900-engineering-project-structure.md](2026-12-27-0900-engineering-project-structure.md) (part of ENG-14)
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decisions

### ENG-14. Error codes, messages and log events are in one place per domain

**Status:** Accepted, partly superseded by ENG-18

**Decision:** Error codes, error messages, log events and named values are not written inside the logic. Each domain has its own files for them. A domain is a folder in `src/`, such as `access` or `relays`.

> **Superseded by ENG-18 (2026-12-27):** In the Hub, a domain is a module in `src/modules/`, a client in `src/integrations/`, or another folder directly in `src/`.

| File in the domain folder | Contains |
|---|---|
| `<domain>-errors.ts` | Every error of the domain: status, code and message together, as one named function per error |
| `<domain>-constants.ts` | Log events with their message, and limits, times and sizes with their unit, in named groups |

```ts
// access/access-errors.ts
export const accessErrors = {
  /** The credential does not exist. */
  credentialNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'credential_not_found', `There is no credential with the ID "${id}".`),
};

// The logic
throw accessErrors.credentialNotFound(id);
```

**Rules:**
- A file is created only when the domain has such values. There is no file for all domains together.
- An error or event has one owner. Another domain imports it from there. What the Hub and the Relay both need is in `packages/shared`.
- The same code with a different message is a separate function in the same group, because the reason is different.
- These stay in the logic: words that TypeScript checks against a named type, such as `status === 'active'`, standard HTTP numbers, SQL, and the help texts of the CLI commands.
- Tests write the expected codes and messages as plain values. Otherwise a wrong change would not be noticed.
- Codes, messages and events do not change when they move.

**Why:** A developer finds all errors and log events of a domain in one file, sees what exists before adding a new one, and can read the logic without long texts. At this revision, 46 API errors are created in 14 files, and 9 of 33 codes are written in more than one place.

**Rejected alternative:** One file with all constants. It mixes independent domains, and every change touches it.

**Consequence:** To read the exact message, a developer opens a second file. The function name must therefore say what happened.
