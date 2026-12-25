# Backend: logs of the Launcher and the host runner

- **Date:** 2026-12-26 00:44 WIB
- **Scope:** Where the services next to the Relay keep their logs, MVP
- **Supersedes:** part of BE-34 in [2026-12-25-1848-backend-observability.md](2026-12-25-1848-backend-observability.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-52)

## Context

BE-34 said that the Launcher and the host runner send their logs to the Relay, and that each line of a call has its `requestId`. Phases 4 and 5 were built differently: both services write their own files. They only pass the lines of an MCP through, so they do not see single calls.

## Decisions

### BE-52. The Launcher and the host runner keep their own logs

**Status:** Superseded by BE-53

**Decision:** The Launcher and the host runner write their own daily files for 7 days and do not send them to the Relay. When an MCP cannot start or stops, they send the reason to the Relay, and the Relay logs it.

**Rules:**
- The `requestId` of a tool call is in the logs of the Hub and the Relay, not in those of the Launcher and the host runner.
- To find out why an MCP does not run, start with the log of the Relay. Search the other logs by `mcp` and `time`.
- The log of the Launcher is in its data volume and in `docker compose logs launcher`. The log of the host runner is in `/opt/mcp-platform/data/logs` and can only be read with admin rights.

**Why:** the most useful information is already in the log of the Relay, and the host runner does not give more details to the Relay, which it does not trust.

**Alternative rejected:** send all lines to the Relay. It adds messages to both contracts and gives little new information.

**Risk:**
- **Low:** more details of the host runner need `sudo` on that machine.
