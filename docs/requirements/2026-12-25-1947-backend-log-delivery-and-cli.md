# Backend: log delivery to Loki, and how the CLI reaches the Hub

- **Date:** 2026-12-25 19:47 WIB
- **Scope:** Sending logs to Loki, and the path of Hub CLI commands, MVP
- **Supersedes:** parts of BE-34 in [2026-12-25-1848-backend-observability.md](2026-12-25-1848-backend-observability.md) and BE-30 in [2026-12-25-1838-backend-rest-api.md](2026-12-25-1838-backend-rest-api.md)
- **Superseded by:** [2026-12-25-2104-backend-relay-logs.md](2026-12-25-2104-backend-relay-logs.md) (part of BE-42)

## Decisions

### BE-42. Logs are sent from the daily files

**Status:** Accepted, partly superseded by BE-45

**Decision:** The Hub reads its own daily log files, sends new lines to Loki's HTTP API, and saves the last sent position. The Relay sends its logs to the Hub in the same way.

> **Superseded by BE-45 (2026-12-25):** The Relay does not send its logs. Only the Hub sends logs, and only to Loki.

**Rules:**
- The position moves only after Loki, or the Hub, confirmed the lines. A line can arrive twice after a crash, but it is not lost.
- Lines that are older than Loki accepts are skipped with a warning.

**Why:** BE-23 promises that no logs are lost when Loki is down. The existing transport `pino-loki` 3.0.0 cannot do this: its README says that the current batch is lost when Loki is not reachable.

**Alternative rejected:** `pino-loki`. It needs less own code, but breaks the promise in BE-23.

**Limit:** logs are kept for 7 days when Loki is connected. Lines that could not be sent in that time stay out of Loki.

### BE-43. The Hub CLI calls the API of the running Hub over a local socket

**Status:** Accepted

**Decision:** `hub` commands in the container call the REST API through a Unix socket in the data folder. First setup and recovery commands work without a running Hub.

**Rules:**
- Only the operating system user of the Hub can open the socket. The public server does not offer it.
- A request through the socket has the rights of the owner, because Docker access already means full control (BE-16).

**Why:** A command is a separate process and cannot close connections that the running Hub holds. Through the API, a change has an immediate effect, and validation and logs are the same as in the dashboard.

**Alternative rejected:** Use the services directly in the CLI process. Removed access could stay active for a short time.

## References

- [pino-loki](https://github.com/Julien-R44/pino-loki)
- [Loki HTTP API](https://grafana.com/docs/loki/latest/reference/loki-http-api/)
