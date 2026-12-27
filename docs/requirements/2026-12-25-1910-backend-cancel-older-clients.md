# Backend: cancellation from older clients

- **Date:** 2026-12-25 19:10 WIB
- **Scope:** How the Hub cancels a call for a client on an older protocol revision, MVP
- **Related:** BE-28, BE-38

## Decisions

### BE-41. The Hub connects a cancel request to the running call

**Status:** Accepted

**Decision:** The Hub keeps a list of running calls in memory. The key is the credential, the MCP, the session ID and the request ID. When an older client sends a cancel request, the Hub finds the call and cancels it.

**Rules:**
- The credential is always part of the key, so one client cannot cancel the call of another.
- The session ID is needed because two connections of the same client can use the same request ID. It is never used to decide access (BE-38).
- A call is removed from the list when it ends.

**Why:** in protocol revision `2026-07-28`, a client cancels a call by closing its request. An older client sends a separate cancel request. The SDK handles older clients without sessions, so it cannot connect this request to the running call. The MCP then keeps running, for example with a long database query or terminal command.

**Alternative rejected:** accept that calls keep running. A user who cancels a command expects it to stop.

**Tested** with a small prototype and an SDK 1.32.3 client (2026-12-25): a client cancels its own call. A call with the same request ID in another session continues. Another credential cannot cancel a call, also not with the right session ID.
