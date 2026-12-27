# Engineering: the name of the web interface

- **Date:** 2026-12-26 23:30 WIB
- **Scope:** The name of the web interface of the Hub in code, API, CLI and documents
- **Related:** ENG-04

## Decision

### ENG-17. The web interface of the Hub is called "console"

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** the owner chose this name. It fits the owner and the users, and was not used for anything else in the project.

**Alternatives rejected:**
- "App": an app is already the AI app that connects to MCPs, such as Claude.
- "Admin panel": users log in too (BE-65), and they are not admins.
- "Platform": it can also mean the whole product.
- "Portal": also possible, but the owner prefers "console".

**Risk (Low):** "console" can be confused with a terminal, or with `console.log` in code. So code and log messages say "terminal" or "CLI" for the terminal.
