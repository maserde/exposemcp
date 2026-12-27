# Backend: official MCP SDK instead of Supergateway

- **Date:** 2026-12-25 18:29 WIB
- **Scope:** How the Relay and Hub speak MCP, MVP
- **Related:** BE-07, BE-41, BE-53

## Decisions

### BE-28. Use the official MCP TypeScript SDK

**Status:** Accepted

**Decision:** The Relay uses the official SDK as an MCP client for stdio, Streamable HTTP and SSE. The Hub uses the official SDK for its public Streamable HTTP endpoint. Supergateway is not used.

**Why:** Fewer parts, no extra process or open port for each MCP, and the same SDK on both sides.

**Alternative rejected:** Keep Supergateway, because calls would be converted to HTTP and back only to reach the MCP.

**Consequences:**
- The SDK starts and stops the MCP processes. We only build the restart (BE-53).
- We keep clients separate for MCPs that remember state between calls.
- The Hub and Relay must handle clients and MCPs that use different protocol revisions.
- The SDK detects the revision of an MCP only when this is turned on: `versionNegotiation: { mode: 'auto' }`.

**Risk:**
- **Low:** a future SDK version may remove SSE, which is marked as deprecated. Pin the version and check this before every update.

**Facts (checked 2026-12-25):** `@modelcontextprotocol/client` 2.6.0 was released on 2026-12-17 with the licence Apache-2.0.

## Test results

**Different protocol revisions (2026-12-25):** a dummy Hub with SDK 2.6.0 between clients and stdio MCPs. "Older" is SDK 1.32.3 with revision `2025-11-25`. "Current" is SDK 2.6.0 with revision `2026-07-28`.

- Passed in all four combinations of older and current: connect, list tools, call, the real error message of a tool, and progress in order.
- **Failed with an older client:** cancel did not stop the MCP. BE-41 fixes this. It passed with a current client.
- An MCP that asks the user a question gets a clear error in all combinations. The dummy Hub did not offer this feature.

**`Host` header of a JetBrains MCP (2026-12-25, WebStorm 2026.3.1):** its server answers 403 unless `Host` is `localhost`. The Relay runs on the host, so the `localhost` address works directly (BE-53). `connect` and `tools/list` passed with 61 tools and an older revision. A tool call was not tested.

## Open items

| # | Item | Affects |
|---|---|---|
| 3 | Decide if MCPs can ask the user a question during a call (elicitation). Until then, such tools return a clear error | BE-28 |

## References

- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [SDK support for revision 2026-07-28](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/support-2026-07-28.md)
