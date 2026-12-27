# Backend: platform observability

- **Date:** 2026-12-25 18:48 WIB
- **Scope:** Errors, connection logs and end-to-end feature logs of the whole platform, MVP
- **Supersedes:** part of BE-23 in [2026-12-25-1820-backend-logging.md](2026-12-25-1820-backend-logging.md). Extends the error shape of ENG-04 in [2026-12-25-1840-engineering-consistency.md](2026-12-25-1840-engineering-consistency.md)
- **Superseded by:** [2026-12-25-1947-backend-log-delivery-and-cli.md](2026-12-25-1947-backend-log-delivery-and-cli.md) (part of BE-34), [2026-12-25-2104-backend-relay-logs.md](2026-12-25-2104-backend-relay-logs.md) (part of BE-34); part of BE-34 by BE-52 in [2026-12-26-0044-backend-local-service-logs.md](2026-12-26-0044-backend-local-service-logs.md), [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (part of BE-34)
- **Current rules of ENG-05:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21)

## Context

BE-22 covers the audit log: which client called which tool. The owner also needs to see how the platform itself works: what failed, which connections dropped, and where a feature stopped.

**Goal:** a developer who did not write the code can find out what went wrong, where and why, from the logs.

## Decisions

### BE-34. All platform logs go to the configured Loki

**Status:** Accepted, partly superseded by BE-42, BE-45, BE-52 and BE-53

**Decision:** Platform errors, connection logs and end-to-end feature logs exist for every part of the platform, and go to the same Loki as the audit log (BE-23). Without Loki, they go to daily files.

> **Superseded by BE-45 (2026-12-25):** Only the logs of the Hub go to Loki. The logs of a Relay, its Launcher and its host runner stay on the machine of the Relay.

| Log type | Examples |
|---|---|
| **Errors** | Unhandled errors, failed calls to Cloudflare or WorkOS, MCP crashes |
| **Connections** | Relay connected, disconnected, reconnected, failed login, MCP started or stopped |
| **Features, end to end** | Each step of a flow, with start, result and duration. Flows: tool call, expose an MCP, pair a Relay, approve a host MCP, login |
| **Audit** | See BE-22 and BE-24 |

**Details (Accepted 2026-12-25):**
- **One ID per flow:** the Hub creates a `requestId` and sends it to the Relay, Launcher and host runner. Every log line of that flow contains it, so one search in Grafana shows the whole path.

  > **Superseded by BE-45 (2026-12-25):** Grafana shows only the part in the Hub. The same `requestId` finds the other part with `relay logs --request <id>` on the machine of the Relay.

  > **Superseded by BE-52 (2026-12-26):** The Launcher and the host runner do not get the `requestId`, because they do not see single calls.

  > **Superseded by BE-53 (2026-12-26):** The Launcher and the host runner do not exist. The `requestId` is in the logs of the Hub and the Relay.

- **Path to Loki:** the Relay sends its logs to the Hub over the WebSocket connection. The Launcher and host runner send theirs to the Relay. Only the Hub has Loki credentials.

  > **Superseded by BE-45 (2026-12-25):** The Relay does not send logs to the Hub. The Launcher and host runner still send theirs to the Relay.

  > **Superseded by BE-52 (2026-12-26):** The Launcher and the host runner keep their own files. They send only the reason of a failure to the Relay.

  > **Superseded by BE-53 (2026-12-26):** There are only the logs of the Hub and the Relay.

- **When the Hub is not reachable:** the Relay keeps its logs in local daily files and sends them after it reconnects.

  > **Superseded by BE-45 (2026-12-25):** The Relay always keeps its logs only in local daily files.

- **Logs from a Relay are not trusted:** the Hub adds the Relay ID itself, and limits their size and number.

  > **Superseded by BE-45 (2026-12-25):** The Hub accepts no log lines from a Relay.

- **Same fields everywhere:** `time`, `level`, `service`, `event`, `requestId`, `relayId`, `mcp`, `durationMs`, `message` and `error`.
- **Real errors:** the log contains the actual error message, type and provider code, not only a general message.
- **MCP output (`stderr`)** stays in local files on the Relay, because it can contain secrets. The log sent to Loki only says that an MCP failed, and its exit code.

  > **Superseded by BE-45 (2026-12-25):** The exit code is only in the log of the Relay. The Hub logs that an MCP is offline or that a call failed.

  > **Superseded by BE-53 (2026-12-26):** The SDK does not report the exit code. The log of the Relay contains the last lines of the MCP output instead.

- **Logging never breaks a feature:** if Loki is slow or down, calls continue.
- **Library:** `pino`, which Fastify already uses, with an existing Loki transport (ENG-02).

  > **Superseded by BE-42 (2026-12-25):** `pino` stays, but the Hub sends the lines from its daily files to Loki, without a transport library.

- **From an error to its logs:** every error response contains the `requestId`, and the dashboard shows it. The developer searches for it in Grafana, or runs a CLI command such as `hub logs --request <id>` when Loki is not set up.
- **Stable error codes:** each known error has a fixed `code`, such as `relay_offline`, so it is easy to search for in the logs and in the code.
- **Useful messages:** an error log says what was tried, what failed and with which IDs. It is logged once, where it is handled, not in every layer.
- **Levels:** `error` needs attention, `warn` is unusual but handled, `info` is a normal step, `debug` is off by default and can be turned on without a new build.

**Not included in the MVP:** metrics, tracing tools and alerts. Alerts can be created in Grafana from these logs.

### ENG-05. Code must be easy to debug

**Status:** Accepted

**Decision:** Every feature is built so that the developer who maintains it later can find a problem quickly. A feature is not finished until its start, result and failures are logged as described in BE-34.

**In practice:**
- Never catch an error without handling or logging it.
- Never replace the real cause with a general message in the log.
- Test at least one failure of each flow, and check that the log explains it.
- Never log secrets, tokens or tool results.
