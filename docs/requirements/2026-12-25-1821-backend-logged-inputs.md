# Backend: protection of logged tool inputs

- **Date:** 2026-12-25 18:21 WIB
- **Scope:** How logged tool inputs are stored in files and in Loki, MVP
- **Supersedes:** part of BE-22 in [2026-12-25-1820-backend-logging.md](2026-12-25-1820-backend-logging.md)
- **Superseded by:** none

## Context

BE-22 said that logged inputs are stored encrypted. BE-23 sends logs to Loki, where encrypted text cannot be searched. The owner enables inputs to find which client ran a query or command, so search is the main use.

## Decisions

### BE-24. Logged inputs are readable in Loki and encrypted in local files

**Status:** Accepted

**Decision:** When inputs are enabled for an MCP:

| Place | Inputs are |
|---|---|
| Loki | Readable and searchable, in a separate log stream |
| Local log files | Encrypted, readable only through the Hub |

**Rules:**
- The Hub shows a clear warning when inputs are enabled.
- Known secret fields are still hidden before the input is written anywhere.

**Why:** Search in Grafana is the reason to enable inputs, and copied log files or backups reveal nothing.

**Alternatives rejected:**
- Readable everywhere: copied files would reveal the inputs.
- Encrypted everywhere: inputs could not be searched in Grafana.

**Risk:**
- **High:** everyone who can query that Loki data source can read the inputs, including SQL queries and shell commands. If Grafana is shared, use a separate Loki tenant for this platform.
