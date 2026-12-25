# Backend: name of the command that approves new client apps

- **Date:** 2026-12-26 02:00 WIB
- **Scope:** Names of the Hub commands for the approval window, MVP
- **Supersedes:** two command names of BE-47 in [2026-12-25-2143-backend-approval-window.md](2026-12-25-2143-backend-approval-window.md)
- **Superseded by:** [2026-12-26-0230-backend-auto-approve.md](2026-12-26-0230-backend-auto-approve.md) (BE-56)

## Decisions

### BE-56. `hub clients approve-all` opens the approval window

**Status:** Superseded by BE-57

**Decision:** Only the names change. The behaviour and the rules of BE-47 stay.

| Step | Old command | New command |
|---|---|---|
| Open for all exposed MCPs, or only for some | `hub clients allow-new [--mcp <mcp>]...` | `hub clients approve-all [--mcp <mcp>]...` |
| Close, and show the apps that got access | `hub clients stop-new` | `hub clients approve-all --stop` |

**Rules:**
- The old names are removed, because nothing is published yet.
- The command does not approve apps that already wait. They must connect again, and the output says so.

**Why:** the name matches `hub clients approve`, so it is easier to find and to remember.

**Alternative rejected:** also approve the waiting apps of the owner at once. An old or unknown request could then get access when the owner only wanted to connect a new app.
