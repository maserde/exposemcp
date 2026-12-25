# Backend: access to an MCP without known tools

- **Date:** 2026-12-26 04:49 WIB
- **Scope:** Approval of client apps, API keys
- **Supersedes:** one rule of BE-57 in [2026-12-26-0230-backend-auto-approve.md](2026-12-26-0230-backend-auto-approve.md)
- **Superseded by:** none

## Decision

### BE-59. Nobody gets access to an MCP while the Hub knows no tools of it

**Status:** Accepted

**Context:** an approval allows the tools that the Hub knows at that moment (BE-21). An MCP that was never online has none. An app that logged in at that time got access to 0 tools. It looked connected, but had no tools, also after the MCP came online.

**Decision:**
- **Auto-approval:** the app stays in the waiting list. The Hub logs `client_not_admitted`. When the MCP is online, the app must connect again.
- **Manual approval, change of access, and new API keys:** the Hub refuses this with a message that names the MCP.
- `hub clients list` shows `(no tools)` after the name of such an MCP.
- **Exceptions:** access with future tools (`--future-tools`), and an explicit empty list of tools in the API.

An MCP that was online before and is offline now is not affected, because the Hub remembers its tools.

**Why:** the owner sees the reason at once, instead of an app without tools.

**Alternatives rejected:**
- Allow the tools automatically when they appear: the owner would allow tools that nobody has seen (BE-21).

**Consequence:** access with 0 tools from version 0.1.0 is not repaired automatically. `hub clients list` shows it, and `hub clients access` corrects it.
