# Backend: connection between the Relay and the host runner

- **Date:** 2026-12-25 18:56 WIB
- **Scope:** How the Relay container and the host runner talk to each other, MVP
- **Supersedes:** part of BE-01 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-37)

## Context

The Relay runs in Docker, and the host runner runs on the host with admin rights (BE-33). Tool calls for host MCPs must pass between them. An admin service should be as hard to reach as possible.

## Decisions

### BE-37. The host runner connects to the Relay on a local port

**Status:** Superseded by BE-53

**Decision:** The host runner opens a WebSocket connection to the Relay. The Relay's port is open only on `127.0.0.1` of that machine. The host runner has no open port. The connection uses the same method and code as the Hub to Relay connection: WebSocket (BE-25) and key pairs (BE-26, BE-27).

**Rules:**
- The owner pairs them once with `sudo relay-host pair`. Both sides check each other on every connection.
- Without a paired key, every connection is refused.
- The host runner checks its own approvals for every start. It does not trust the Relay.
- The shared connection code is written once and used by the Hub, Relay and host runner.

**Why:** The admin service has no open port, and the same method works on macOS and Linux. On Linux, containers usually cannot reach a port on the host's `127.0.0.1`.

**Alternatives rejected:**
- The host runner listens on a port: every local program could reach an admin service.
- A shared socket file: not expected to work reliably on macOS, where Docker runs in a virtual machine (not tested).

**Risks:**
- **Medium:** a compromised Relay can use host MCPs that are already approved. The restricted OS user (BE-20) limits the damage.
- **Low:** other local programs can reach the Relay's port. They are refused without a paired key.
