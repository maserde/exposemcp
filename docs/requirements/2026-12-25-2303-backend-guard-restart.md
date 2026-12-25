# Backend: restart after a network guard stops

- **Date:** 2026-12-25 23:03 WIB
- **Scope:** What happens when the network guard of an MCP container stops, MVP
- **Supersedes:** part of BE-40 in [2026-12-25-1910-backend-container-network.md](2026-12-25-1910-backend-container-network.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-48)

## Decisions

### BE-48. The Launcher removes both containers, and the Relay asks for a new start

**Status:** Superseded by BE-53

**Decision:** When a guard stops, the Launcher removes the guard and its MCP container. The Relay then asks the Launcher to start the MCP again.

**Why:** Only the Relay decides which MCPs run. It already starts an MCP again after every other failure, so the Launcher stays small (BE-32) and there is only one place with retry rules.

**Alternative rejected:** The Launcher restarts both by itself: the Launcher and the Relay would both have retry rules, and the Launcher could restart an MCP that the owner just removed.

**Consequence:** The MCP is offline for a short time, about 2 seconds in the test. It never runs without the protection of a guard.
