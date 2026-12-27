# Backend: where the CLI reads logs

- **Date:** 2026-12-25 21:02 WIB
- **Scope:** `hub logs`, MVP
- **Related:** BE-23

## Decision

### BE-44. `hub logs` reads only the local files

**Status:** Accepted

**Decision:** `hub logs` always reads the daily files of the Hub, also when Loki is connected.

**Why:** the command also works when Loki is down, and the Hub needs no Loki login that can read. Grafana already searches older logs.

**Alternative rejected:** read from Loki when it is connected. It needs more code and more rights in Loki.

**Limit:** with Loki, the files stay for 7 days. Older logs are only in Loki.
