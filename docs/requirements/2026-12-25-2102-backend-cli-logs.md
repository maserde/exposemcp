# Backend: where the CLI reads logs

- **Date:** 2026-12-25 21:02 WIB
- **Scope:** `hub logs`, MVP
- **Supersedes:** part of BE-23 in [2026-12-25-1820-backend-logging.md](2026-12-25-1820-backend-logging.md)
- **Superseded by:** none

## Decision

### BE-44. `hub logs` reads only the local files

**Status:** Accepted

**Decision:** `hub logs` always reads the daily files of the Hub, also when Loki is connected. The rule for the dashboard in BE-23 does not change.

**Why:** The command also works when Loki is down, and Loki needs no login that can read. Grafana already searches older logs.

**Alternative rejected:** Read from Loki when it is connected. It needs more code and more rights in Loki.

**Limit:** with Loki, the files stay for 7 days. Older logs are only in Loki.
