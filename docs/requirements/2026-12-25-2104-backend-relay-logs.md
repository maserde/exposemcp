# Backend: Relay logs stay on the Relay

- **Date:** 2026-12-25 21:04 WIB
- **Scope:** Which logs the Hub stores and sends to Loki, MVP
- **Supersedes:** parts of BE-34 in [2026-12-25-1848-backend-observability.md](2026-12-25-1848-backend-observability.md) and BE-42 in [2026-12-25-1947-backend-log-delivery-and-cli.md](2026-12-25-1947-backend-log-delivery-and-cli.md)
- **Superseded by:** none

## Decision

### BE-45. The Hub stores only its own logs, and accepts no logs from a Relay

**Status:** Accepted

**Decision:** The Hub writes the audit log and all platform logs itself, and only the Hub sends logs to Loki. A Relay keeps its logs in daily files on its own machine for 7 days. It cannot send log lines to the Hub.

**Why:** Relays run on devices and servers of clients. The owner cannot trust their log lines, and the lines can contain private details of the client.

**Rules:**
- The Hub closes the connection of a Relay that sends log lines.
- The Hub logs each failed call with its `requestId` and error code. The error text can come from the Relay, so it is not trusted, and the Hub cuts it at 500 characters.
- To see the side of the Relay, run `relay logs --request <id>` on its machine.

**Alternative rejected:** Accept Relay logs as untrusted, with the Relay ID added by the Hub and a size limit. The content can still be false.

**Consequences:**
- One search in Grafana shows only the part of a flow that runs in the Hub. The `requestId` is the same on both sides.
- To find out why an MCP does not start, the owner needs help from the person who runs the Relay.
- The audit log does not depend on the Relay. But the Relay decides what a tool answers, so it can report a false success or failure.
