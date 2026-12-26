# Backend: data for the dashboard

- **Date:** 2026-12-26 12:06 WIB
- **Scope:** More data for the first version of the dashboard, and where the activity is stored
- **Supersedes:** part of BE-23 in [2026-12-25-1820-backend-logging.md](2026-12-25-1820-backend-logging.md)
- **Superseded by:** [2026-12-26-1829-backend-cli-scope.md](2026-12-26-1829-backend-cli-scope.md) (part of BE-66)

**Not built yet.** Version 0.2.0 has none of this data in its API.

> **Update (2026-12-26):** Built in phase 8, for the release after 0.2.0, without the title and description of an MCP (BE-69). 500,000 rows need about 200 MB, not 350 MB. See the [result](../implementations/2026-12-26-1852-phase-8-result.md).

## Decisions

### BE-66. Extra data in the first version

**Status:** Accepted, partly superseded by BE-69

| Data | Source |
|---|---|
| Name and picture of a user | WorkOS |
| Last used, for each client and API key | The Hub saves the time on the client or key, at most every few minutes |
| Title and description of each MCP | The owner enters them. The technical name stays the identifier |
| Activity: who called which tool | BE-67 |

> **Superseded by BE-69 (2026-12-26):** The title and description of an MCP are built with the pages of the dashboard, not before.

### BE-67. The activity is stored in a database table for 30 days

**Status:** Accepted

**Decision:** The Hub saves one row for each tool call: time, user, client or API key, MCP, tool, result, error code, duration and `requestId`. The dashboard reads the activity from this table, on every Hub, with or without Loki.

**Rules:**
- The audit files and Loki stay as they are (BE-22, BE-23, BE-24).
- Tool inputs and results are never in this table.
- A row also has the names, so the history stays readable after a client is deleted.
- Rows older than 30 days are deleted in small groups. The period is a setting.
- When a row cannot be saved, the tool call still works, and the Hub logs the real error.
- Lists use a cursor and an index for time, user, client and MCP.

**Why:** the dashboard must filter by person, client, MCP and time. Files are slow for this and stay for only 7 days with Loki, and Loki is optional.

**Alternatives rejected:**
- Read the audit files: slow to filter, and only 7 days with Loki.
- Read from Loki: the page would be empty on a Hub without Loki, and the Hub would need a login that can read.

**Measured (2026-12-26),** in the Hub image 0.2.0 on a Docker volume, on a Mac, with test data:

| | 100,000 rows | 1,000,000 rows |
|---|---|---|
| Save one row, median / 99% | 0.12 / 2.4 ms | 0.12 / 4.5 ms |
| Newest 50, or 50 of one user | under 0.1 ms, 99% under 1 ms | under 0.1 ms, 99% under 0.2 ms |
| 50 rows with three filters | 15 ms, 99% 35 ms | 18 ms, 99% 53 ms |
| Delete 1,000 old rows, slowest | 19 ms | 28 ms |
| Size | 69 MB | 689 MB |

Each row is saved directly. Collecting rows in memory first is not needed at this speed, and would lose rows in a crash.

### BE-68. The activity has its own database file, and a maximum size

**Status:** Accepted

**Decision:** The activity is in `activity.sqlite`, next to `hub.sqlite`. It is not part of the automatic backups or the export. The Hub keeps at most 500,000 rows (about 350 MB) and deletes the oldest first.

**Why:**
- The Hub keeps up to 14 automatic copies of its database, and an export reads the whole database into memory. A large activity table would fill the disk and could stop the export.
- A problem with the activity cannot damage the settings, users and keys.
- An app that calls tools in a loop cannot fill the disk.

**Consequence:** after a restore on another machine, the activity list starts empty. The older calls are still in Loki, when it is connected.

**Alternative:** the same file as the other data, and accept larger backups.
