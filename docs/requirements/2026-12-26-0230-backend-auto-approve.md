# Backend: auto-approval of new client apps

- **Date:** 2026-12-26 02:30 WIB
- **Scope:** Approval of client apps, MVP
- **Supersedes:** BE-47 in [2026-12-25-2143-backend-approval-window.md](2026-12-25-2143-backend-approval-window.md), BE-56 in [2026-12-26-0200-backend-approve-all-command.md](2026-12-26-0200-backend-approve-all-command.md), and part of BE-09 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** one rule by BE-59 in [2026-12-26-0449-backend-access-without-tools.md](2026-12-26-0449-backend-access-without-tools.md), and one rule by BE-60 in [2026-12-26-1044-backend-users.md](2026-12-26-1044-backend-users.md)

## Decision

### BE-57. The owner can turn auto-approval on and off

**Status:** Accepted, partly superseded by BE-59 and BE-60

**Decision:** A switch replaces the approval window of 10 minutes. While it is on, new apps of the owner get access at once. It has no time limit. It is off by default.

| Step | Command |
|---|---|
| Turn on for all exposed MCPs, or only for some | `hub clients auto-approve on [--mcp <mcp>]...` |
| Turn off | `hub clients auto-approve off` |
| Show the current state | `hub clients auto-approve` |

The API is `GET`, `PUT` and `DELETE` on `/api/v1/auto-approval`.

**New rules:**
- The choice is saved in the database, so it stays after a restart of the Hub.
- It belongs to the account that turned it on. After a setup with another owner, it is off.
- Without `--mcp`, it also includes MCPs that are exposed later.
- Turning it off does not remove access that apps got before.

**Rules that stay from BE-47:**
- It works only for the account of the owner. The owner must have logged in to the Hub once.
  > **Superseded by BE-60 (2026-12-26):** The switch is still only for the owner, but clients of the users on the list (`hub users`) also get access without waiting.
- An app gets only the MCP that it asks for, with the tools that the MCP has at that time.
  > **Superseded by BE-59 (2026-12-26):** When the Hub knows no tools of the MCP, the app waits instead of getting access to nothing.
- An app that has access to another MCP keeps it and gets the new MCP too.
- An app that waits must connect again. A blocked app stays blocked.
- The app is remembered (BE-46) when its redirect addresses allow this.
- The audit log contains `client_admitted` for each app and MCP, with the redirect addresses.

**Why:** the owner decides how long new apps get access, and the name says what the command does. "Approve all" sounded permanent, but it ended after 10 minutes.

**Alternatives rejected:**
- Keep the window and name it `hub approval-window open|close`: the owner preferred a switch without a time limit.
- Have both the window and the switch: two ways to do the same.

**Risk:**
- **Medium, high when a terminal or database MCP is exposed:** when somebody tricks the owner into a login while this is on, that app gets access at once. This can now happen at any time, not only during 10 minutes. Blocking the app later does not undo what it already did. Use `--mcp` with harmless MCPs, or turn it off after connecting the apps.
