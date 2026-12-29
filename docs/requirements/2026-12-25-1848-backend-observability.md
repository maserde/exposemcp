# Backend: platform observability

- **Date:** 2026-12-25 18:48 WIB
- **Scope:** Errors, connection logs and end-to-end feature logs of the whole platform, MVP
- **Related:** BE-22, BE-23, BE-24, BE-42, BE-44, BE-45, BE-53

## Decisions

### BE-34. All platform logs go to the configured Loki

**Status:** Accepted

**Decision:** The Hub sends its platform logs to the same Loki as the audit log (BE-23). Without Loki, they go to daily files. The Relay keeps its own logs on its machine (BE-45).

| Log type | Examples |
|---|---|
| **Errors** | Unhandled errors, failed calls to Cloudflare or the login provider, MCP crashes |
| **Connections** | Relay connected, disconnected, reconnected, failed login, MCP started or stopped |
| **Features, end to end** | Start, result and duration of each step. Flows: tool call, expose an MCP, pair a Relay, login |
| **Audit** | See BE-22 and BE-24 |

**Rules:**
- **One ID per flow:** the Hub creates a `requestId` and sends it to the Relay. Every log line of the flow contains it, in the Hub and in the Relay.
- **From an error to its logs:** every error response contains the `requestId`, and the console shows it. Search for it in Grafana, or run `hub logs --request <id>`. For the part in the Relay, run `relay logs --request <id>` on its machine.
- **Loki credentials:** only the Hub has them.
- **MCP output (`stderr`)** stays on the machine of the Relay, because it can contain secrets. The log of the Relay contains its last lines. The SDK does not report the exit code. The Hub logs only that an MCP is offline or that a call failed.
- **Stable error codes:** each known error has a fixed `code`, such as `relay_offline`.
- **Library:** `pino`, which Fastify already uses. BE-42 describes how the lines reach Loki.
- `debug` logs can be turned on without a new build.
- Fields, levels and the content of error logs: ENG-05 in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** the audit log shows which client called which tool. The owner also needs to see what failed, which connections dropped, and where a feature stopped.

**Not in the MVP:** metrics, tracing tools and alerts. Alerts can be created in Grafana from these logs.

### ENG-05. Code must be easy to debug

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** a developer who did not write the code can find out from the logs what went wrong, where and why.
