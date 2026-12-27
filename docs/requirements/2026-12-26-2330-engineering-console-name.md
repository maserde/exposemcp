# Engineering: the name of the web interface

- **Date:** 2026-12-26 23:30 WIB
- **Scope:** The name of the web interface of the Hub in code, API, CLI and documents
- **Supersedes:** the word "dashboard" for this web interface in all older documents. Extends the glossary of ENG-04 in [2026-12-25-1840-engineering-consistency.md](2026-12-25-1840-engineering-consistency.md)
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decision

### ENG-17. The web interface of the Hub is called "console"

**Status:** Accepted

**Decision:** The web interface where the owner manages the Hub, and where users see their own access, is called **console**. The word "dashboard" is not used for it anymore.

**Rules:**
- New code, messages, API descriptions and documents say "console", for example "console login".
- "Dashboard" stays correct for the website of another product, such as the WorkOS dashboard.
- Older documents keep their text and their file names. There, "dashboard" means the console.
- In log messages and code, "console" never means the terminal. Use "terminal" or "CLI" for that.

**Why:** the owner chose this name. It fits the owner and the users, and was not used for anything else in the project.

**Alternatives rejected:**
- "App": an app is already the AI app that connects to MCPs, such as Claude. "Disconnect an app" and "log in to the app" would then mean two different things.
- "Admin panel": users log in too (BE-65), and they are not admins.
- "Platform": it can also mean the whole product.
- "Portal": also possible, but the owner prefers "console".

**Risk:**
- **Low:** "console" can be confused with a terminal, or with `console.log` in code. The rule above reduces this.
