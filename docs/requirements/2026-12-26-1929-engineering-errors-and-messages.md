# Engineering: errors and messages per domain

- **Date:** 2026-12-26 19:29 WIB
- **Scope:** Error codes, error messages, log events and other named values in all packages
- **Related:** ENG-12, ENG-18

## Decisions

### ENG-14. Error codes, messages and log events are in one place per domain

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** a developer finds all errors and log events of a domain in one file, sees what exists before adding a new one, and can read the logic without long texts. Before this decision, 46 API errors were created in 14 files, and 9 of 33 codes were written in more than one place.

**Alternative rejected:** one file with all constants. It mixes independent domains, and every change touches it.

**Consequence:** to read the exact message, a developer opens a second file. The function name must therefore say what happened.
