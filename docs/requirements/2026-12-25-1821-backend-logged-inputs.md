# Backend: protection of logged tool inputs

- **Date:** 2026-12-25 18:21 WIB
- **Scope:** How logged tool inputs are stored in files and in Loki, MVP
- **Related:** BE-22, BE-23

## Decisions

### BE-24. Logged inputs are readable in Loki and encrypted in local files

**Status:** Accepted

**Decision:** When inputs are enabled for an MCP:

- **Loki:** inputs are readable and searchable, in a separate log stream.
- **Local log files:** inputs are encrypted, and readable only through the Hub.

**Rules:**
- The Hub shows a clear warning when inputs are enabled.
- Known secret fields are hidden before the input is written anywhere.

**Why:** Search in Grafana is the reason to enable inputs, and copied log files or backups reveal nothing.

**Alternatives rejected:**
- Readable everywhere: copied files would reveal the inputs.
- Encrypted everywhere: inputs could not be searched in Grafana.

**Risk:**
- **High:** everyone who can query that Loki data source can read the inputs, including SQL queries and shell commands. If Grafana is shared, use a separate Loki tenant for this platform.
