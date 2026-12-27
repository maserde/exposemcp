# Backend: overlapping changes of access

- **Date:** 2026-12-26 20:27 WIB
- **Scope:** Changes of access groups, and of the access groups of users and API keys
- **Related:** BE-30. Fixes C-BUG-02 of the [refactoring plan](../implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md)

## Decisions

### BE-70. The Hub refuses an access change that is based on old data

**Status:** Accepted

**Decision:** A client that reads a list, changes it and sends it back can also send the list it read. If the saved list is different, the Hub changes nothing and answers 409 `resource_changed`.

| Request | Optional field |
|---|---|
| `PATCH /api/v1/access-groups/{id}` | `expectedAccess` |
| `PATCH /api/v1/users/{id}` | `expectedAccessGroupIds` |
| `PATCH /api/v1/api-keys/{id}` | `expectedAccessGroupIds` |

- The order in the lists does not matter. Without the field, the Hub does not compare.
- The Hub locks the row, compares and saves in one transaction, on SQLite and PostgreSQL.
- The CLI commands `access-groups allow`, `disallow`, `assign` and `unassign` always send the field. They do not repeat a refused change.
- The console should send the field for the same changes.

**Why:** two commands at the same time could lose one change. This could give back access that was just removed.

**Alternative rejected:** send `updatedAt` and compare it. Two changes in the same millisecond have the same time, and deleting an access group changes its members without changing their time.
