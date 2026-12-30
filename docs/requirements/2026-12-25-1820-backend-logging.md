# Backend: audit log and logging with Grafana Loki

- **Date:** 2026-12-25 18:20 WIB
- **Scope:** What the platform logs, and where the logs go, MVP
- **Related:** BE-24, BE-34, BE-42, BE-44, BE-45, BE-67, BE-71

## Decisions

### BE-22. The audit log stores basic facts, and inputs only when enabled per MCP

**Status:** Accepted

**Decision:**

| Data | Stored |
|---|---|
| Time, credential, client, MCP, tool, MCP tool group of a [group link](2026-12-30-1255-backend-mcp-group-link.md), result status, duration | Always |
| Tool inputs | Only when the owner enables it for that MCP |
| Tool results | Never |

**Rules:**
- Known secret fields in inputs are hidden, and inputs are cut at a size limit.
- Inputs are deleted after 30 days and basic facts after 90 days. Both periods can be changed. When Loki is connected, the local files stay for only 7 days (BE-23). In Loki, the retention is set in Loki, not by the Hub.
- Inputs are encrypted in local files, but readable in Loki (BE-24).
- The Relay keeps its own copy of the basic facts, so there is a second source if the Hub's log is changed.

**Why:** The owner must see which client called which tool. Inputs can contain passwords or personal data, and results can contain database rows or source files.

**Alternatives rejected:**
- Always store inputs: too much sensitive data by default.
- Store results: large, and a copy of private data.

**Risk:**
- **Medium:** hiding secrets is not perfect. A password inside a SQL query or shell command can still be stored.

### BE-23. Logs go to Grafana Loki, or to daily files when Loki is not set up

**Status:** Accepted

**Decision:** Grafana Loki is the logging system. It is configured in Integration Settings, in the console or with the CLI. The Hub always writes daily files, and also sends them to Loki when it is connected (BE-42).

**Rules:**
- The audit log and the application logs are in separate files, for example `audit-2026-12-25.log` and `app-2026-12-25.log`.
- Each line is one JSON object, with the same fields in files and in Loki.
- Log files are on a Docker volume, so they survive a container update.
- When Loki is connected, the files are kept for 7 days. If Loki is down, the Hub sends the lines later.
- `hub logs` always reads the local files (BE-44). The console reads logs from Loki when it is connected, and from the files otherwise.
- The activity list of the console comes from a database table (BE-67). All other logs stay out of the database.
- Loki labels have few possible values, such as service, log type and MCP. Credential and client IDs stay in the log line.
- The Relay writes daily files only, and has no Loki credentials (BE-45).
- Tokens, API keys and integration secrets are never logged.

**Consequence:** Loki is external. The platform's Compose file does not start it.

**Limit (tested 2026-12-25 with Loki 3.6.0 and its default settings):** Loki rejects lines older than 7 days, and lines about 1 hour behind the newest line of the same stream.
