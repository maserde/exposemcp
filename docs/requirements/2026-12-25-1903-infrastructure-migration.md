# Infrastructure: moving from the current setup

- **Date:** 2026-12-25 19:03 WIB
- **Scope:** How the owner's current MCP setup moves to the new platform
- **Supersedes:** none. Extends BE-15 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (part of INF-04)

## Context

The MCPs are in daily use through an older gateway. Its tunnel also serves other hostnames.

## Decisions

### INF-04. The old and new setup run side by side until every client has moved

**Status:** Accepted, partly superseded by BE-53

**Decision:** The new platform uses its own tunnel (BE-15) and new hostnames. MCPs and clients move one at a time. The old setup stays unchanged until the end.

**Order:**
1. Grafana: read-only and in a container, so the risk is low
2. Hoppscotch
3. JetBrains IDEs. Both setups can use the same IDE at the same time (not tested)
4. `desktop-commander`: needs the host runner and has the highest risk
5. After one week without problems, stop the old processes, and remove only their hostnames from the old tunnel

   > **Superseded by BE-53 (2026-12-26):** No MCP runs in an isolated container, and `desktop-commander` needs no host runner. The order stays.

**Rules:**
- For each MCP, test Claude, Gemini and ClickUp Brain before moving on (BE-38).
- To go back, point the client to its old address again.
- The unrelated hostnames of the old tunnel are never changed.
- Old credentials stop working when the old setup is stopped.

**Alternative rejected:** Switch everything at once on the current hostnames, because one failure would stop all MCPs.

**Consequence:** Each client needs the new address once.
