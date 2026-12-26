# Backend: new and changed MCP tools

- **Date:** 2026-12-25 18:18 WIB
- **Scope:** What the Hub does when an MCP adds or changes tools, MVP
- **Supersedes:** part of BE-19 in [2026-12-25-1813-backend-tool-access.md](2026-12-25-1813-backend-tool-access.md)
- **Superseded by:** [2026-12-26-1156-backend-access-groups.md](2026-12-26-1156-backend-access-groups.md) (part of BE-21)

## Context

An MCP update can add a tool, or change the description or inputs of an existing tool. New tools can silently give a client more power. AI clients follow tool descriptions, so a harmful change there can mislead them.

## Decisions

### BE-21. New tools are blocked by default, changed tools show a warning

**Status:** Accepted, partly superseded by BE-62

**Decision:** The owner chooses per credential and MCP how new tools are handled:

| Mode | New tools |
|---|---|
| **Selected tools** (default) | Hidden and blocked until the owner allows them |
| **Include future tools** | Allowed automatically |

> **Superseded by BE-62 (2026-12-26):** For users on the list, the owner chooses this per MCP in an access group or in direct access, not per client.

**Rules:**
- When an MCP is given to a credential, all its current tools are allowed unless the owner selects fewer.
- New tools are shown as "New, needs review" in the dashboard and in the CLI, for example `hub tools pending`.
- When the description or inputs of an existing tool change, the tool keeps working and the Hub shows a warning.
- The Hub stores the last approved tool list, so it can detect changes.

**Why:** Updates cannot silently give a client more power, and trusted clients can still avoid the review step.

**Alternatives rejected:**
- Always allow new tools: an update could add access without a decision.
- Block changed tools: clients would break after many normal updates.

**Risk:**
- **Medium:** a harmful change to an existing tool can work until the owner sees the warning. Pinned MCP versions reduce this. Remote URL MCPs can change at any time.
