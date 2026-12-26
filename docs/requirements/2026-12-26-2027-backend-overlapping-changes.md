# Backend: overlapping changes of access

- **Date:** 2026-12-26 20:27 WIB
- **Scope:** Changes of access groups, and of the access groups of users and API keys
- **Supersedes:** none. Extends BE-30 in [2026-12-25-1838-backend-rest-api.md](2026-12-25-1838-backend-rest-api.md)
- **Superseded by:** none

## Decisions

### BE-70. The Hub refuses an access change that is based on old data

**Status:** Accepted (as C-BUG-02 in the [refactoring plan](../implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md))

**Decision:** A client that reads a list, changes it and sends it back can also send the list it read. If the saved list is different, the Hub changes nothing and answers 409 `resource_changed`.

| Request | Optional field |
|---|---|
| `PATCH /api/v1/access-groups/{id}` | `expectedAccess` |
| `PATCH /api/v1/users/{id}` | `expectedAccessGroupIds` |
| `PATCH /api/v1/api-keys/{id}` | `expectedAccessGroupIds` |

- The order in the lists does not matter. Without the field, the request works as before.
- The Hub locks the row, compares and saves in one transaction. This works on SQLite and PostgreSQL.
- The CLI commands `access-groups allow`, `disallow`, `assign` and `unassign` always send the field. They do not repeat a refused change.

**Why:** Two commands at the same time could lose one change. This could give back access that was just removed.

**Rejected alternative:** Send `updatedAt` and compare it. Two changes in the same millisecond have the same time, and deleting an access group changes its members without changing their time.

**Consequence:** The future dashboard should send the field for the same changes.
