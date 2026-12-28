# Implementation plan: backend for the dashboard

- **Date:** 2026-12-26 12:09 WIB
- **Status:** Accepted (2026-12-26). Phases 7 to 10 are done (0.3.0 and 0.4.0)
- **Scope:** Hub CLI, API and database for MCP tool groups, the login of users and the data of the console. The pages are planned separately
- Related: BE-62, BE-65 to BE-69, BE-74 to BE-78

The phases continue the [first plan](2026-12-25-1915-implementation-plan.md), and its rules apply.

## Extra rules

- One branch per phase. Merge only after the tests, the WebStorm inspection (ENG-09) and the check against the decisions.
- API v1 and released commands keep working (BE-30). New fields are only added.
- Database changes only add tables and columns. Test every migration on SQLite and PostgreSQL (BE-14).
- CLI first: the owner can use every feature with `hub`. The CLI and later pages use the same API (BE-43).

## Commands

All support `--json`.

| Phase | Command | What it does |
|---|---|---|
| 7 | `hub mcp-tool-groups list`, `show <group>` | Groups with counts, or the MCPs, tools, users and keys of one group |
| 7 | `hub mcp-tool-groups create <name>`, `remove <group>` | New empty group, or delete it and show who loses access |
| 7 | `hub mcp-tool-groups allow <group> --mcp <mcp> [--tool <tool>]... [--future-tools]`, `disallow <group> --mcp <mcp>` | Adds or replaces the tools of an MCP (without `--tool`, all current tools), or removes the MCP |
| 7 | `hub mcp-tool-groups assign\|unassign <group> --user <email>` or `--key <key>` | Gives or takes a group |
| 7 | `hub users allow <email> [--mcp-tool-group <group>]... [--mcp <mcp>]... [--tool <tool>]... [--future-tools]` | A new user needs at least one group or MCP |
| 7 | `hub users show <email>` | Groups, clients, and each tool with its source |
| 7 | `hub keys create <name> --mcp-tool-group <group>` | New option |
| 8 | `hub activity list [--user] [--client] [--key] [--mcp] [--result] [--since] [--until] [--limit]` | Who called which tool |
| 8 | `hub clients list`, `hub keys list` | Now with "last used" |
| 9 | `hub users invite <email>` | Sends the invitation again |

`hub users allow --mcp` replaces the whole direct access of the user and does not change groups. `--mcp-tool-group` does not change direct access. `--tool` works with one `--mcp`. A user who needs different tools of several MCPs gets an MCP tool group. There is no `hub mcps describe` (BE-69).

## Phase 7: MCP tool groups

Done, [result](2026-12-26-1242-phase-7-result.md). Rules:

- Access comes from MCP tool groups and direct access, per tool, and all clients of a user follow it. API keys can use groups.
- `mcpIds` of `/api/v1/users` and `hub users allow --mcp` mean direct access with all current tools.
- The first client of a user saves their WorkOS ID, name and picture, after WorkOS confirms the verified email. The clients of the owner and of people not on the list work as before.
- A client of a listed user that asks for an MCP without access is refused. It does not wait for approval.
- A blocked client stays blocked. A removed user loses everything from the next request.
- Adding a person who already has approved clients returns a warning with the access that they lose.
- The access is read with one query per request, only for the called MCP.
- A new tool also reaches groups and users with "include future tools" (BE-21).

## Phase 8: data for the console

Done, [result](2026-12-26-1852-phase-8-result.md). Task 8.2 (title and description of an MCP) moved to the pages of the console (BE-69). Rules:

- Last used of clients and API keys is saved at most every 5 minutes.
- Activity is one row per tool call in `activity.sqlite`, with its own migrations. Hourly cleanup in groups of 1,000: older than 30 days, and more than 500,000 rows.
- `GET /api/v1/activity` filters by user, client or key, MCP, result and time. The page is cut in the database.
- A row that cannot be saved never stops or slows a call with an error. The Hub logs the cause.
- A damaged `activity.sqlite` is moved aside, logged as an error, and does not stop the start.
- Exports and daily backups do not contain the activity.
- Targets with 500,000 rows: a filtered page under 100 ms, saving a row under 10 ms, for 99% of requests.

## Phase 9: login of users

Done after 0.3.0, [result](2026-12-27-0010-phase-9-result.md). Two test steps were not done. Rules:

- The login goes to the AuthKit page. The Hub accepts the owner and listed people with a verified email.
- The session has a `role`. One shared check protects all owner routes, and another accepts both roles. A test finds all owner routes automatically and expects 403 for a `user`, so a new route without the check fails.
- A user cannot read or change the client of another user.
- The login saves the WorkOS ID when the user has no client yet, and updates name and picture.
- The Hub invites a user when added, can send again, and shows why WorkOS refused (BE-77).
- `/api/v1/me`: profile, MCPs with addresses and allowed tools, and own clients.
- **Disconnect:** an app can hold and renew a valid login. So the Hub refuses all logins of this client from before the disconnect, and removes the app's authorization at WorkOS. The person can connect again with a new login. A blocked client stays blocked (BE-75).
- The audit log knows the actor `user`.

## Phase 10: release 0.3.0

Released before phase 9, without the login of users and its WorkOS settings. The update from 0.2.0 and the way back were tested in temporary containers. Release notes must say: a client of a listed user gets exactly the access of the user. If the owner had limited one client to fewer tools, it gets **more** tools after the update.

## Risks

| Level | Risk | What we do |
|---|---|---|
| High | A login no longer means "owner" | Shared check and the automatic test |
| High | A change of the access check opens too much or blocks everybody | Tests for each kind of client, and with a 0.2.0 database |
| Medium | The AuthKit page behaves differently from the direct Google login | Test with real accounts |
| Medium | A client gets more tools after the update | Release notes, `GET /api/v1/users/{id}/tools` |

## Confirmed with this plan

1. After the first login or client, the saved WorkOS ID decides who the user is, not the email. This replaces a rule of BE-60, and a changed email keeps the same person.
2. A disconnected app comes back only with a new login of the person.
3. "My access" has no commands. The owner sees the data with `hub users show` (BE-43).
4. Phase 8 comes before phase 9, because it is useful in the CLI at once.

## After this plan

The pages of the console need their own decisions (`FE-01` and later). The generated OpenAPI document is the contract.
