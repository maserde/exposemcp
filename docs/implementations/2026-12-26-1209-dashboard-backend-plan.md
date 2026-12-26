# Implementation plan: backend for the dashboard

- **Date:** 2026-12-26 12:09 WIB
- **Status:** Accepted (2026-12-26)
- **Scope:** Hub CLI, API and database for access groups, the login of users, and the data of the dashboard. The pages of the dashboard are planned separately
- **Based on:** BE-62 in [access groups](../requirements/2026-12-26-1156-backend-access-groups.md), BE-65 in [user login](../requirements/2026-12-26-1202-backend-user-login.md), and BE-66 to BE-68 in [dashboard data](../requirements/2026-12-26-1206-backend-dashboard-data.md)

This plan says in which order we build. The decisions say what we build. If they differ, the decision is right. The phases continue the numbers of the [first plan](2026-12-25-1915-implementation-plan.md), and its rules for every phase also count here.

## Extra rules

- One branch per phase. Merge only after the tests, the WebStorm inspection (ENG-09) and the check against the decisions.
- API v1 and the released commands keep working (BE-30). New fields are only added.
- Database changes only add tables and columns. Every migration is tested on SQLite and PostgreSQL (BE-14).

- **CLI first:** the dashboard has no pages yet, so the owner must be able to use every new feature with `hub`. A phase is finished only when its commands work and are tested. The CLI and the later pages use the same API (BE-43), so nothing is built twice.

## Commands

All of them also support `--json`, as the released commands do.

| Phase | Command | What it does |
|---|---|---|
| 7 | `hub access-groups list` | Groups, with the number of MCPs, users and keys |
| 7 | `hub access-groups show <group>` | MCPs, tools, users and keys of one group |
| 7 | `hub access-groups create <name>` | A new, empty group |
| 7 | `hub access-groups allow <group> --mcp <mcp> [--tool <tool>]... [--future-tools]` | Adds an MCP, or replaces its tools. Without `--tool`, all current tools |
| 7 | `hub access-groups disallow <group> --mcp <mcp>` | Takes an MCP out of the group |
| 7 | `hub access-groups assign <group> --user <email>` or `--key <key>` | Gives the group to a user or an API key |
| 7 | `hub access-groups unassign <group> --user <email>` or `--key <key>` | Takes it away |
| 7 | `hub access-groups remove <group>` | Deletes the group, and shows who loses access |
| 7 | `hub users allow <email> [--access-group <group>]... [--mcp <mcp>]... [--tool <tool>]... [--future-tools]` | Released command with new options. At least one group or MCP is needed for a new user |
| 7 | `hub users show <email>` | Groups, clients, and each tool with its source |
| 7 | `hub keys create <name> --access-group <group>` | Released command with a new option |
| 8 | `hub activity list [--user] [--client] [--key] [--mcp] [--result] [--since] [--limit]` | Who called which tool |
| 8 | `hub mcps describe <mcp> --title <text> --description <text>` | Text for people. The name does not change |
| 8 | `hub clients list`, `hub keys list` | Released commands, now with "last used" |
| 9 | `hub users invite <email>` | Sends the invitation again |

> **Superseded by BE-69 (2026-12-26):** There is no `hub mcps describe`. The CLI is for administration and inspection. See [the decision](../requirements/2026-12-26-1829-backend-cli-scope.md).

`hub users allow --mcp` still replaces the whole direct access of the user, as released. It does not change their groups, and `--access-group` does not change the direct access. `--tool` works with one `--mcp`. A user who needs different tools of several MCPs gets an access group.

## Phase 7: access groups

**Result:** the access of a user comes from access groups and direct access, per tool, and all their clients follow it.

| # | Task | Main files in `packages/hub/src` |
|---|---|---|
| 7.1 | Migration `006`: tables for access groups, their MCPs and tools, and their users and API keys. Direct access of users per tool, with "include future tools". The WorkOS ID, name and picture in `users` | `db/migrate.ts`, `db/database.ts` |
| 7.2 | Existing users keep their MCPs. The migration gives them all tools that are known at that moment | `db/migrate.ts` |
| 7.3 | One shared place that reads and saves "MCPs and tools" for groups, users and credentials, instead of three copies | `access/` |
| 7.4 | Access groups: create, read, change, delete. The answer contains the number of users and API keys | `access/access-group-*.ts` |
| 7.5 | The first client of a user saves their WorkOS ID, name and picture, after WorkOS confirms the verified email. From then on, a tool call uses the access of the user. The clients of the owner and of people who are not on the list work as before | `access/mcp-authorizer.ts`, `access/auto-approval.ts`, `workos/workos-connection.ts` |
| 7.6 | API keys use their groups and their direct access | `access/credential-service.ts` |
| 7.7 | A new tool also reaches groups and users with "include future tools" (BE-21) | `access/mcp-repository.ts` |
| 7.8 | API: `/api/v1/access-groups`. Users and API keys get `accessGroupIds` and `access`. `GET /api/v1/users/{id}/tools` shows each tool and where it comes from | `access/*-routes.ts` |
| 7.9 | CLI: all commands of phase 7 above | `cli/access-group-commands.ts` (new), `cli/user-commands.ts`, `cli/credential-commands.ts` |

**Details:**
- `mcpIds` of `/api/v1/users` and `hub users allow --mcp` keep working. They mean direct access with all current tools.
- A client of a user on the list that asks for an MCP without access is refused. It does not wait for approval, because the owner decides on the user.
- A blocked client stays blocked. A removed user loses everything from the next request.
- Adding a person who already has approved clients returns a warning with the access that they lose.
- The access is read with one query per request, only for the MCP that is called.

**Done when:**
- The owner can do every task of this phase with `hub` alone, from a new group to the check with `hub users show`.
- Two clients of one user have the same tools, and a change of a group reaches both at the next request.
- A tool that comes from two groups stays until it is removed from both.
- A database of version 0.2.0 is updated, and its users, clients and keys still work.
- The time of the access check is measured with 100 users, 20 groups and 500 tools, before and after the change.

## Phase 8: data for the dashboard

**Result:** the owner sees names, last use and activity in the CLI, and the API has the same data for the pages.

| # | Task | Main files in `packages/hub/src` |
|---|---|---|
| 8.1 | Last used for clients and API keys, saved at most every 5 minutes | `access/mcp-authorizer.ts`, `access/credential-repository.ts` |
| 8.2 | Title and description of an MCP | `access/mcp-*.ts`, `cli/mcp-commands.ts` |
| 8.3 | `activity.sqlite` with its own migrations, and one row for each tool call | `activity/` (new), `paths.ts` |
| 8.4 | Hourly cleanup in groups of 1,000: older than 30 days, and more than 500,000 rows | `activity/` |
| 8.5 | `GET /api/v1/activity` with filters for user, client or key, MCP, result and time. The page is cut in the database, not in memory | `activity/activity-routes.ts` (new) |
| 8.6 | CLI: all commands of phase 8 above | `cli/activity-commands.ts` (new), `cli/mcp-commands.ts`, `cli/credential-commands.ts` |

> **Superseded by BE-69 (2026-12-26):** Task 8.2 moves to the pages of the dashboard.

**Reliability of the activity:**
- A row that cannot be saved never stops or slows a tool call with an error. The Hub logs the cause.
- When `activity.sqlite` is damaged, the Hub moves it aside, starts a new one and logs this as an error. It does not stop the start of the Hub.

**Done when:**
- `hub activity list` answers "who used this MCP last Tuesday, and did it fail?".
- A tool call works while the activity file cannot be written.
- The Hub starts with a damaged activity file.
- An export and a daily backup do not contain the activity.
- With 500,000 rows, a filtered page takes less than 100 ms, and saving a row less than 10 ms, for 99% of the requests.

## Phase 9: login of users

> **Order changed by the owner (2026-12-26):** Version 0.3.0 is released before this phase, with phases 7 and 8 and the fixes of the [code audit](2026-12-26-1906-code-audit-and-refactoring-plan.md). The login of users comes with the next version.

> **State (2026-12-27):** Built and tested with the owner, see the [result](2026-12-27-0010-phase-9-result.md). Two steps of the test were not done.

**Result:** an invited person logs in with AuthKit, and the API gives them only their own data. Until the pages exist, they see no page after the login. This phase is therefore after the data, which is useful in the CLI at once.

| # | Task | Main files in `packages/hub/src` |
|---|---|---|
| 9.1 | The login goes to the AuthKit page. The Hub accepts the owner, and people on the list with a verified email | `login/owner-login.ts` |
| 9.2 | The session has a `role`. One shared check protects all owner routes, and another one accepts both roles | `login/login-routes.ts`, `http/public-server.ts` |
| 9.3 | The login also saves the WorkOS ID when the user has no client yet, and updates the name and picture | `access/user-repository.ts`, `workos/workos-connection.ts` |
| 9.4 | The Hub sends an invitation when a user is added, and can send it again. It shows the reason when WorkOS refuses it, for example because the account already exists | `access/user-service.ts` |
| 9.5 | `/api/v1/me`: profile, MCPs with addresses and allowed tools, and own clients | `access/me-routes.ts` (new) |
| 9.6 | Disconnect an own client, see below | `access/`, `workos/workos-connection.ts` |
| 9.7 | The audit log knows the actor `user` | `audit/audit-log.ts`, `http/owner-routes.ts` |

**How disconnect works:** an app can hold a valid login for some minutes, and can renew it. Deleting only the entry in the Hub would let it come back at once. The Hub therefore refuses all logins of this client from before the disconnect, and also removes the authorization of the app at WorkOS. The person can connect the app again with a new login. A client that the owner blocked stays blocked.

**Done when:**
- A test finds all owner routes automatically, calls each one as a `user`, and gets 403. A new route without the check makes the test fail.
- A user cannot read or change the client of another user, also with its correct ID.
- A person who is not on the list, or has an email that is not verified, cannot log in.
- After the removal of a user, their open console session stops at the next request.
- A disconnected app cannot come back with its old login.

**Test with the owner:** a real second account accepts an invitation, logs in, connects an app and disconnects it. The owner login still works on the AuthKit page, also the "log in again" check before a secret is changed.

## Phase 10: release 0.3.0

> **Changed by the owner (2026-12-26):** This phase comes before phase 9. The login of users and its settings in WorkOS are not part of 0.3.0. The `start`, `status` and `stop` of the Relay were tested on macOS and Linux (INF-08), and the update from 0.2.0 and the way back in temporary containers.

| # | Task |
|---|---|
| 10.1 | README: access groups, login of users, and the settings in WorkOS |
| 10.2 | Test the update from 0.2.0, and the way back, in a temporary Compose project |
| 10.3 | Publish 0.3.0, after the owner agrees |
| 10.4 | Update the real Hub, after the owner agrees |

**Must be in the release notes:** a client of a user on the list gets exactly the access of the user. When the owner had limited one client to fewer tools, this client gets **more** tools after the update.

## After this plan

The pages of the dashboard need their own decisions (`FE-01` and later), for example the framework. The generated OpenAPI document is the contract between both parts.

## Risks

| Level | Risk | What we do |
|---|---|---|
| High | A login no longer means "owner" | Shared check, and the automatic test in phase 9 |
| High | The change of the access check opens too much or blocks everybody | Tests for each kind of client, and a test with a database of 0.2.0 |
| Medium | The AuthKit page behaves differently from the direct Google login | Test with real accounts before the merge of phase 9 |
| Medium | One client of a user gets more tools after the update | Release notes, and `GET /api/v1/users/{id}/tools` to check it |

## Confirmed with this plan

| # | Choice | Reason |
|---|---|---|
| 1 | After the first login or first client, the saved WorkOS ID decides who the user is, not the email. This replaces a rule of BE-60 | The person stays the same after a change of the email, and WorkOS is not needed for each new MCP |
| 2 | A disconnected app can come back only with a new login of the person | The person can correct a mistake without the owner, and an old login is useless |
| 3 | "My access" has no commands. The owner sees the same data with `hub users show` | The CLI always acts as the owner (BE-43), and users have no access to the Hub machine |
| 4 | The data (phase 8) comes before the login of users (phase 9) | It is useful in the CLI at once. The login needs pages to be useful |
