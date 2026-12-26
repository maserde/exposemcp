# Backend: audit log and logging with Grafana Loki

- **Date:** 2026-12-25 18:20 WIB
- **Scope:** What the platform logs, and where the logs go, MVP
- **Supersedes:** none. Extends BE-11 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** [2026-12-25-1821-backend-logged-inputs.md](2026-12-25-1821-backend-logged-inputs.md) (part of BE-22), [2026-12-25-1848-backend-observability.md](2026-12-25-1848-backend-observability.md) (part of BE-23); part of BE-23 by BE-44 in [2026-12-25-2102-backend-cli-logs.md](2026-12-25-2102-backend-cli-logs.md), [2026-12-26-1206-backend-dashboard-data.md](2026-12-26-1206-backend-dashboard-data.md) (part of BE-23)

## Context

The owner must be able to see which client called which tool. Tool inputs can contain passwords or personal data, and results can contain database rows or source files, so logging everything would turn the Hub into a copy of private data.

## Decisions

### BE-22. The audit log stores basic facts, and inputs only when enabled per MCP

**Status:** Accepted, partly superseded by BE-24

**Decision:**

| Data | Stored |
|---|---|
| Time, credential, client, MCP, tool, result status, duration | Always |
| Tool inputs | Only when the owner enables it for that MCP |
| Tool results | Never |

**Rules:**
- Known secret fields in inputs are hidden, and inputs are cut at a size limit.
- Inputs are deleted after 30 days and basic facts after 90 days. Both periods can be changed. In Loki, the retention is set in Loki, not by the Hub.
- Inputs are stored encrypted. How this works with log files and Loki is open item 1.

  > **Superseded by BE-24 (2026-12-25):** Inputs are encrypted in local files, but readable in Loki.

- The Relay keeps its own copy of the basic facts, so there is a second source if the Hub's log is changed.

**Alternatives rejected:**
- Always store inputs: too much sensitive data by default.
- Store results: large, and a copy of private data.

**Risk:**
- **Medium:** hiding secrets is not perfect. A password inside a SQL query or shell command can still be stored.

### BE-23. Logs go to Grafana Loki, or to daily files when Loki is not set up

**Status:** Accepted, partly superseded by BE-34, BE-44 and BE-67. BE-45 restores the statement about Relay files

**Decision:** Grafana Loki is the logging system. It is configured in Integration Settings, in the dashboard or with the CLI. Until it is set up, the Hub writes logs to files, with one file per date.

**Details (Accepted 2026-12-25):**
- This applies to both the audit log and the application logs, in separate files, for example `audit-2026-12-25.log` and `app-2026-12-25.log`.
- Each line is one JSON object, with the same fields in files and in Loki.
- Log files are on a Docker volume, so they survive a container update.
- When Loki is connected, the Hub still writes the daily files and keeps them for 7 days. If Loki is down, no logs are lost and the Hub can send them later.
- The dashboard and CLI read logs from Loki when it is connected, and from the files otherwise. Logs are not stored in SQLite.

  > **Superseded by BE-44 (2026-12-25):** The CLI always reads the local files. The rule for the dashboard stays.
  >
  > **Superseded by BE-67 (2026-12-26):** The activity list of the dashboard comes from a database table, also when Loki is connected. All other logs stay out of the database.

- Loki labels have few possible values, such as service, log type and MCP. Credential and client IDs stay in the log line.
- The Relay writes daily files only. It has no Loki credentials.

  > **Superseded by BE-34 (2026-12-25):** The Relay still has no Loki credentials, but it sends its logs to the Hub, and the Hub sends them to Loki.
  >
  > **Superseded by BE-45 (2026-12-25):** The Relay writes daily files only, as first decided.

- Tokens, API keys and integration secrets are never logged.

**Consequence:** Loki is external. The platform's Compose file does not start it.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Closed by BE-24** ([2026-12-25-1821-backend-logged-inputs.md](2026-12-25-1821-backend-logged-inputs.md)). Original item: Decide how tool inputs are protected in log files and in Loki. Encrypted inputs cannot be searched in Grafana | BE-22, BE-23 |
| 2 | **Closed (2026-12-25)**, tested with Loki 3.6.0 and its default settings: 7 days, and about 1 hour behind the newest line of the same stream. Original item: Check how old a log line can be before Loki rejects it, because this limits sending logs later | BE-23 |
