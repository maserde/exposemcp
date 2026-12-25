# Backend: official MCP SDK instead of Supergateway

- **Date:** 2026-12-25 18:29 WIB
- **Scope:** How the Relay and Hub speak MCP, MVP
- **Supersedes:** BE-08 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (parts of BE-28)

## Context

BE-08 chose Supergateway to turn every MCP into a Streamable HTTP server. After BE-25, the Relay sends calls over WebSocket and no client talks to it over HTTP. Only the Hub must be a Streamable HTTP server. The Relay only needs to be an MCP client.

**Facts (checked 2026-12-25 in the package registry and repository):**
- `@modelcontextprotocol/client` 2.6.0 was released on 2026-12-17. Its licence is Apache-2.0.
- It includes stdio, Streamable HTTP and SSE client transports. SSE is marked as deprecated.
- It can detect if an MCP uses revision `2026-07-28` or an older one. This is off by default (`versionNegotiation: { mode: 'auto' }` turns it on).

## Decisions

### BE-28. Use the official MCP TypeScript SDK

**Status:** Accepted, partly superseded by BE-53

**Decision:** The Relay uses the official SDK as an MCP client for stdio, Streamable HTTP and SSE. The Hub uses the official SDK for its public Streamable HTTP endpoint. Supergateway is not used.

**Why:** Fewer parts, no extra process or open port for each MCP, and the same SDK on both sides.

**Alternative rejected:** Keep Supergateway, because calls would be converted to HTTP and back only to reach the MCP.

**Consequences:**
- We build starting, restarting and reusing MCP processes ourselves.

  > **Superseded by BE-53 (2026-12-26):** The SDK starts and stops the processes. We only build the restart.
- We keep clients separate for MCPs that remember state between calls.
- The Hub and Relay must handle clients and MCPs that use different protocol revisions.

**Risk:**
- **Low:** a future SDK version may remove SSE. Pin the version and check this before every update.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Closed, passed (2026-12-25).** See Test results. Original item: Test the SDK with a JetBrains MCP from a container, including the `Host` header check | BE-28 |
| 2 | **Closed, passed with one gap (2026-12-25).** See Test results. The gap is handled in BE-41 ([2026-12-25-1910-backend-cancel-older-clients.md](2026-12-25-1910-backend-cancel-older-clients.md)). Original item: Test how a client on one protocol revision can use an MCP on another | BE-28 |
| 3 | Decide if MCPs can ask the user a question during a call (elicitation). Until then, such tools return a clear error | BE-28 |

## Test results

**Host endpoint from a container (2026-12-25):** SDK client 2.6.0 in `node:24-alpine` on Colima, against the WebStorm 2026.3.1 MCP server on the host. The test ran `connect` and `tools/list` only, not a tool call.

| Method | Result |
|---|---|
| Default, URL `http://host.docker.internal:64344/stream` | Failed, 403 |
| `Host` header set through `requestInit` or `undici` fetch | Failed, 403 |
| URL `http://localhost:64344/stream`, with a custom address lookup in an `undici` agent that connects to `host.docker.internal` | Passed, 61 tools |
| Custom fetch built on `node:http` with the `Host` header set | Passed, 61 tools |

Automatic version detection also worked. WebStorm uses an older protocol revision.

**Recommended method (Accepted 2026-12-25):** the custom address lookup, because it needs less code and `Host` is correct without changing headers.

> **Superseded by BE-53 (2026-12-26):** The Relay is not in a container, so `localhost` works and the custom lookup is gone.

**Different protocol revisions (2026-12-25):** a dummy Hub with SDK 2.6.0 between clients and stdio MCPs. "Older" is SDK 1.32.3 with revision `2025-11-25`. "Current" is SDK 2.6.0 with revision `2026-07-28`.

| Feature | Older client, older MCP | Older client, current MCP | Current client, older MCP | Current client, current MCP |
|---|---|---|---|---|
| Connect, list tools, call | Passed | Passed | Passed | Passed |
| Real error message of a tool | Passed | Passed | Passed | Passed |
| Progress, in order | Passed | Passed | Passed | Passed |
| Cancel stops the MCP | **Failed** | **Failed** | Passed | Passed |
| MCP asks the user a question | Clear error | Clear error | Clear error | Clear error |

- Detecting the revision of an MCP is automatic, but it must be turned on in the SDK (`versionNegotiation: { mode: 'auto' }`).
- The dummy Hub did not offer the feature for questions to the user, so an error was expected. Only the clear message was checked.

## References

- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [SDK support for revision 2026-07-28](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/support-2026-07-28.md)
