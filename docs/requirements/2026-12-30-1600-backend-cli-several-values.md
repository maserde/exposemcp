# Backend: several values in one option of the Hub CLI

- **Date:** 2026-12-30 16:00 WIB
- **Scope:** Options of the `hub` commands that take more than one value
- **Related:** [BE-72](2026-12-26-2037-backend-audit-and-cli-input.md), [BE-90](2026-12-28-1643-backend-mcp-tool-groups.md), [BE-91](2026-12-29-1340-backend-cli-help-and-output.md)

## Decisions

### BE-105. Commas separate several values of one option

**Status:** Accepted

**Decision:** An option that takes several values accepts them in one value, separated by commas: `--mcp grafana,datagrip`. Repeating the option still works, and both forms can be mixed.

| Options | Commas |
|---|---|
| `--mcp`, `--mcp-tool-group` (old name `--access-group`), `--tool`, `--action`, `--secret`, `--remove-env`, `--remove-header`, `--prefix` | Separate the values |
| `--arg`, `--env`, `--header` | Stay in the value. Repeat the option for each value |

**Rules:**
- Spaces around a value are removed.
- An empty value, as in `a,,b` or `a,`, is an error, and nothing is changed.
- Each part counts as one value. So `--tool` with `--mcp a,b` is refused, as with two `--mcp`.
- A tool with a comma in its name is selected by its ID.

**Why:** one short option is easier to type than the same option many times.

**Alternatives rejected:**
- Commas also in `--arg`, `--env` and `--header`: a comma can be part of the value, so a correct value would be split.
- Ignore empty values: a typing mistake could hide a missing MCP or tool.

**Consequence:** a script that passes a tool name with a comma must use the ID now.
