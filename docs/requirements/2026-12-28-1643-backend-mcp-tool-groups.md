# Backend: the name "MCP tool group"

- **Date:** 2026-12-28 16:43 WIB
- **Scope:** The name of the sets of MCP tools that users and API keys get
- **Related:** [BE-62](2026-12-26-1156-backend-access-groups.md), which says what these groups do, BE-30, [BE-88](2026-12-28-1545-backend-custom-roles.md)

## Decision

### BE-90. "Access group" is now called "MCP tool group"

**Status:** Accepted

**Decision:** The new name is used everywhere: code, files, database, API, CLI, logs, manual and glossary. What a group does stays the same (BE-62).

| | New | Old, still works |
|---|---|---|
| CLI command | `hub mcp-tool-groups` | `hub access-groups` |
| CLI option | `--mcp-tool-group` | `--access-group` |
| API path | `/api/v1/mcp-tool-groups` | `/api/v1/access-groups` |

**Rules:**
- The old names are only aliases for the same code. Help, OpenAPI and the manual show the new name, and say once that the old name means the same.
- Each place in the code that keeps an old name has a comment: "access group" is the old name of "MCP tool group" (BE-90). There are few such places: the aliases, and the old migrations, which never change.
- A migration renames the tables and columns and keeps all data. A backup with the old names can be restored.
- Fields, fixed values and error codes in the API have only the new name, for example `mcpToolGroupIds` instead of `accessGroupIds`. This is an exception to BE-30.
- The role actions are `mcp_tool_groups.read` and `mcp_tool_groups.manage` (BE-88).

**Why:** a role gives access too, so "access group" did not show the difference. A role contains actions in the Hub, and an MCP tool group contains MCP tools.

**Alternatives rejected:**
- Only clearer texts: the confusing name stays.
- "Tool group": shorter, but does not say directly that these are MCP tools.
- Old and new names for every field: fixed values such as `"type": "access_group"` cannot have two names, so the old name would stay in the answers.

**Risk:**
- **Low:** a program that reads or sends the old fields must change. The API accepts only a login session and has no console pages yet, so such programs are unlikely.
