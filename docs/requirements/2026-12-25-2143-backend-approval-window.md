# Backend: approval window for new client apps

- **Date:** 2026-12-25 21:43 WIB
- **Scope:** Approval of client apps, MVP
- **Supersedes:** part of BE-09 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md). Extends BE-46 in [2026-12-25-2128-backend-remembered-apps.md](2026-12-25-2128-backend-remembered-apps.md)
- **Superseded by:** [2026-12-26-0200-backend-approve-all-command.md](2026-12-26-0200-backend-approve-all-command.md) (command names of BE-47), [2026-12-26-0230-backend-auto-approve.md](2026-12-26-0230-backend-auto-approve.md) (BE-47)

## Context

A new app is blocked until the owner approves it (BE-09). The Hub sends the reason, but Gemini shows only "We had trouble connecting to this server" (checked on 2026-12-25). So the owner does not see that an approval is needed, and must add the MCP in Gemini a second time.

## Decision

### BE-47. The owner can allow new apps for 10 minutes

**Status:** Superseded by BE-57

**Decision:** The owner opens a window, adds the MCPs in the client apps, and closes the window. Apps that connect during this time get access at once. Later, the owner can block the ones that are not wanted.

| Step | Command |
|---|---|
| Open for all exposed MCPs, or only for some | `hub clients allow-new [--mcp <mcp>]...` |
| Close, and show the apps that got access | `hub clients stop-new` |
| Block an app | `hub clients revoke <id>` |

> **Superseded by BE-56 (2026-12-26):** The commands are `hub clients approve-all` and `hub clients approve-all --stop`.

**Rules:**
- It works only for the account of the owner. The owner must have logged in to the Hub once, so that the Hub knows this account.
- An app gets only the MCP that it asks for, with the tools that the MCP has at that time.
- An app that has access to another MCP already, such as Claude, keeps it and gets the new MCP too.
- An app that waits is allowed when it connects again during the window. A blocked app stays blocked.
- The app is remembered (BE-46) when its redirect addresses allow this.
- The window ends after 10 minutes, when the owner closes it, or when the Hub restarts.
- The audit log contains `client_admitted` for each app and MCP, with the redirect addresses.
- `hub clients list` shows the requested MCP and the time.

**Why:** The first try works in every client, and one window is enough for several apps. Gemini uses a separate app for each MCP.

**Alternatives rejected:**
- A window that ends after the first app: the owner must open it again for each MCP in Gemini.
- A notification by email or chat: the first try still fails, and it needs a new integration.
- Always allow the apps of the owner: any app that tricks the owner into a login gets access at once.

**Risk:**
- **Medium:** when somebody tricks the owner into a login during the window, that app gets access to one MCP. Blocking it later stops new calls, but it does not undo what the app already did. Use `--mcp` when a terminal or database MCP is exposed.

**Later:** the dashboard can offer the same as a button. With Loki, an alert in Grafana for `client_needs_approval` shows apps that arrive outside a window.
