# Infrastructure: moving from the current setup

- **Date:** 2026-12-25 19:03 WIB
- **Scope:** How the owner's current MCP setup moves to the new platform
- **Related:** BE-15, BE-38

## Decisions

### INF-04. The old and new setup run side by side until every client has moved

**Status:** Accepted. The move is finished ([result](../implementations/2026-12-26-0510-phase-6-3-result.md)).

**Decision:** The new platform uses its own tunnel (BE-15) and new hostnames. MCPs and clients move one at a time, and the MCP with the lowest risk moves first. The old setup stays unchanged until the end.

**Rules:**
- For each MCP, test Claude, Gemini and ClickUp Brain before moving on (BE-38).
- To go back, point the client to its old address again.
- The old tunnel also serves unrelated hostnames. They are never changed.
- Old credentials stop working when the old setup is stopped.

**Alternative rejected:** switch everything at once on the current hostnames. One failure would stop all MCPs.

**Consequence:** each client needs the new address once.
