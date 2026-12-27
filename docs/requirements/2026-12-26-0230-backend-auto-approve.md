# Backend: auto-approval of new client apps

- **Date:** 2026-12-26 02:30 WIB
- **Scope:** Approval of client apps, MVP
- **Related:** BE-09, BE-46, BE-59, BE-60

## Decision

### BE-57. The owner can turn auto-approval on and off

**Status:** Accepted

**Decision:** While the switch is on, new apps of the owner get access at once. It has no time limit. It is off by default.

| Step | Command |
|---|---|
| Turn on for all exposed MCPs, or only for some | `hub clients auto-approve on [--mcp <mcp>]...` |
| Turn off | `hub clients auto-approve off` |
| Show the current state | `hub clients auto-approve` |

The API is `GET`, `PUT` and `DELETE` on `/api/v1/auto-approval`.

**The switch:**
- It works only for the account of the owner. The owner must have logged in to the Hub once. Clients of the users on the list get access without waiting through BE-60.
- The choice is saved in the database, so it stays after a restart of the Hub.
- It belongs to the account that turned it on. After a setup with another owner, it is off.
- Without `--mcp`, it also includes MCPs that are exposed later.
- Turning it off does not remove access that apps got before.

**The apps:**
- An app gets only the MCP that it asks for, with the tools that the MCP has at that time. When the Hub knows no tools of the MCP, the app waits (BE-59).
- An app that has access to another MCP keeps it and gets the new MCP too.
- An app that waits must connect again. A blocked app stays blocked.
- The app is remembered (BE-46) when its redirect addresses allow this.
- The audit log contains `client_admitted` for each app and MCP, with the redirect addresses.

**Why:** the first try works in every client, the owner decides how long new apps get access, and the name says what the command does.

**Alternatives rejected:**
- A window of 10 minutes (BE-47): the owner preferred a switch without a time limit.
- Have both the window and the switch: two ways to do the same.

**Risk:**
- **Medium, high when a terminal or database MCP is exposed:** when somebody tricks the owner into a login while this is on, that app gets access at once. Blocking the app later does not undo what it already did. Use `--mcp` with harmless MCPs, or turn it off after connecting the apps.
