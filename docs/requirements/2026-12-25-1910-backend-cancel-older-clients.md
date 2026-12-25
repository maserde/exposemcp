# Backend: cancellation from older clients

- **Date:** 2026-12-25 19:10 WIB
- **Scope:** How the Hub cancels a call for a client on an older protocol revision, MVP
- **Supersedes:** none. Extends BE-28 in [2026-12-25-1829-backend-mcp-sdk.md](2026-12-25-1829-backend-mcp-sdk.md) and BE-38 in [2026-12-25-1903-backend-gemini-support.md](2026-12-25-1903-backend-gemini-support.md)
- **Superseded by:** none

## Context

In the current protocol revision (`2026-07-28`), a client cancels a call by closing its request. An older client sends a separate cancel request instead. The SDK handles older clients without sessions, so it cannot connect the cancel request to the running call. In the test, the client stopped waiting, but the MCP kept running.

This matters for actions such as a long database query or terminal command.

## Decisions

### BE-41. The Hub connects a cancel request to the running call

**Status:** Accepted

**Decision:** The Hub keeps a list of running calls in memory. The key is the credential, the MCP, the session ID and the request ID. When an older client sends a cancel request, the Hub finds the call and cancels it.

**Rules:**
- The credential is always part of the key, so one client cannot cancel the call of another.
- The session ID is needed because two connections of the same client can use the same request ID. The Hub already returns one (BE-38). It is never used to decide access.
- A call is removed from the list when it ends.

**Alternative rejected:** Accept that calls keep running, because a user who cancels a command expects it to stop.

## Test results

**Small prototype with an SDK 1.32.3 client (2026-12-25):**

| Case | Result |
|---|---|
| Client A cancels its call | The call was cancelled |
| Client B, same credential and request ID, other session | Its call finished normally |
| Another credential tries to cancel the call of B with B's session ID | No effect |
