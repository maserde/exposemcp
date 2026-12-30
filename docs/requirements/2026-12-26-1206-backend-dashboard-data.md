# Backend: data for the dashboard

- **Date:** 2026-12-26 12:06 WIB
- **Scope:** More data for the first version of the console, and where the activity is stored
- **Related:** BE-22, BE-23, BE-24, BE-69. Built in phase 8, see the [result](../implementations/2026-12-26-1852-phase-8-result.md)

## Decisions

### BE-66. Extra data in the first version

**Status:** Accepted

| Data | Source |
|---|---|
| Name and picture of a user | The login provider (BE-94), if it has them |
| Last used, for each client and API key | The Hub saves the time on the client or key, at most every few minutes |
| Activity: who called which tool | BE-67 |
| Title and description of each MCP | The owner enters them. The technical name stays the identifier. Not built yet: they come with the pages of the console (BE-69) |

### BE-67. The activity is stored in a database table for 30 days

**Status:** Accepted

**Decision:** The Hub saves one row for each tool call: time, user, client or API key, MCP, tool, MCP tool group of a [group link](2026-12-30-1255-backend-mcp-group-link.md), result, error code, duration and `requestId`. The console reads the activity from this table, on every Hub, with or without Loki.

**Rules:**
- The audit files and Loki stay as they are (BE-22, BE-23, BE-24).
- Tool inputs and results are never in this table.
- A row also has the names, so the history stays readable after a client is deleted.
- Rows older than 30 days are deleted in small groups. The period is a setting.
- When a row cannot be saved, the tool call still works, and the Hub logs the real error.
- Lists use a cursor and an index for time, user, client and MCP.
- Each row is saved directly. Collecting rows in memory first would lose rows in a crash.

**Why:** the console must filter by person, client, MCP and time. Files are slow for this and stay for only 7 days with Loki, and Loki is optional.

**Alternatives rejected:**
- Read the audit files: slow to filter, and only 7 days with Loki.
- Read from Loki: the page would be empty on a Hub without Loki, and the Hub would need a login that can read.

**Speed:** direct saving is fast enough. With 500,000 rows, one row takes 0.04 ms (median). The phase 8 result has all values.

### BE-68. The activity has its own database file, and a maximum size

**Status:** Accepted

**Decision:** The activity is in `activity.sqlite`, next to `hub.sqlite`. It is not part of the automatic backups or the export. The Hub keeps at most 500,000 rows (about 200 MB) and deletes the oldest first.

**Why:**
- The Hub keeps up to 14 automatic copies of its database, and an export reads the whole database into memory. A large activity table would fill the disk and could stop the export.
- A problem with the activity cannot damage the settings, users and keys.
- A client that calls tools in a loop cannot fill the disk.

**Consequence:** after a restore on another machine, the activity list starts empty. The older calls are still in Loki, when it is connected.

**Alternative rejected:** the same file as the other data, with larger backups.
