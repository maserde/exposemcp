# Backend: access groups

- **Date:** 2026-12-26 11:56 WIB
- **Scope:** What decides which tools a user or an API key can use
- **Supersedes:** parts of BE-09 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md), BE-19 in [2026-12-25-1813-backend-tool-access.md](2026-12-25-1813-backend-tool-access.md), BE-21 in [2026-12-25-1818-backend-tool-changes.md](2026-12-25-1818-backend-tool-changes.md) and BE-60 in [2026-12-26-1044-backend-users.md](2026-12-26-1044-backend-users.md)
- **Superseded by:** none

**Not built yet.** Version 0.2.0 still saves a separate copy of the access on each client.

> **Update (2026-12-26):** Built in phase 7, for the release after 0.2.0. See the [result](../implementations/2026-12-26-1242-phase-7-result.md).

## Context

The dashboard is the next step. The owner must be able to give the same access to several people and scripts, and to see what one person can use. With a copy on each client, the list of the user and the copies can become different.

## Decision

### BE-62. Access belongs to the user, and comes from access groups and direct access

**Status:** Accepted

**Decision:** An **access group** is a named set of MCPs and tools. It can be given to users and to API keys. There is only this one kind of group.

```text
client of a user on the list → user → tools from access groups + tools from direct access
API key → tools from access groups + tools from direct access
```

**Rules:**
- A user or a key can have several access groups. The result is the sum. There is no rule that denies a tool.
- Access is set per tool, in access groups and in direct access.
- An MCP that is added without a choice of tools gives all its current tools. Tools that appear later stay blocked, unless "include future tools" is on for that MCP (BE-21).
- All clients of a user on the list have exactly the access of the user. The owner can block one client, but not give it more or less.
- A change of a group or a user counts from the next request.
- When a client was approved by hand and its person is added to the list, the access of the user replaces that approval. The Hub warns when this removes something.
- The clients of the owner, and of people who are not on the list, keep their own access per client.

**Why:** there is one place that answers "what can this person use?", and one change reaches all their apps.

**Alternatives rejected:**
- Groups of people that point to sets of access: a second level that is useful only with many people. It can be added later.
- Groups for whole MCPs only: too broad for MCPs that can run commands or read data.
- Different access for each client of one user: two places would decide.

**Risks:**
- **High:** some tools can do the work of others, such as a terminal or a general API tool (BE-19). Allowing one of them can make the limits on other tools useless. The dashboard should warn about them.
- **Medium:** one wrong change of a group affects all its users and keys. The dashboard should show who is affected before saving.

## Open items

- **Dashboard login for users:** closed by BE-65 in [2026-12-26-1202-backend-user-login.md](2026-12-26-1202-backend-user-login.md).
- **More data for the dashboard:** closed by BE-66 in [2026-12-26-1206-backend-dashboard-data.md](2026-12-26-1206-backend-dashboard-data.md).
