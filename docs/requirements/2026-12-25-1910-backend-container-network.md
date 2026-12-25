# Backend: network limits for MCP containers

- **Date:** 2026-12-25 19:10 WIB
- **Scope:** How an MCP container is kept away from the host and private network, MVP
- **Supersedes:** part of BE-05 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md), part of BE-32 in [2026-12-25-1842-backend-launcher.md](2026-12-25-1842-backend-launcher.md), part of INF-02 in [2026-12-25-1900-infrastructure-images.md](2026-12-25-1900-infrastructure-images.md)
- **Superseded by:** [2026-12-25-2303-backend-guard-restart.md](2026-12-25-2303-backend-guard-restart.md) (part of BE-40), [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-40)

## Context

BE-05 says that containers cannot reach the host or private network. Docker does not do this by default: in the test, a normal container reached programs on the host, the router and another container.

## Decisions

### BE-40. A small network guard for each MCP container

**Status:** Superseded by BE-53

**Decision:** The Launcher starts a small guard container for each MCP. The guard sets firewall rules (`iptables`) that block private address ranges, and the MCP container uses the guard's network. The internet stays available.

**Rules:**
- Only the guard gets the `NET_ADMIN` and `NET_RAW` capabilities. The MCP container gets none, so it cannot change the rules. This changes the BE-32 rule "always refuses extra Linux capabilities" for the guard only.
- The guard runs only our own image, with no MCP code or secrets.
- The MCP starts only after the guard reports that the rules are active.
- If the guard stops, the MCP has no network. The Launcher then restarts both.

  > **Superseded by BE-48 (2026-12-25):** The Launcher removes both containers, and the Relay asks for a new start.

- An MCP can reach a private address only as an exception for one exact address and port. The owner approves it with the Relay CLI, like a host endpoint (BE-17).

**Why:** The rules use addresses, not names, so an MCP cannot avoid them with its own DNS name. Nothing changes in the owner's Docker or firewall settings.

**Alternatives rejected:**
- Internal Docker network with a web proxy: many programs ignore proxy settings and would lose internet access.
- Firewall rules on the Docker host: needs more rights and changes the owner's system.

**Consequences:**
- One more small container for each running MCP.
- A Grafana on the same machine needs an exception.

**Risks:**
- **Medium:** an MCP can still send data to any internet address. This design does not prevent that.
- **Low:** an MCP can still look up names through Docker's DNS.

## Test results

**Colima, Docker 29.5.2, `node:24-alpine` (2026-12-25):**

| Target | Normal container | With guard |
|---|---|---|
| Internet, by name and by address | Reachable | Reachable |
| Programs on the host | Reachable | Blocked |
| Docker gateway address | Reachable | Blocked |
| Router on the local network | Reachable | Blocked |
| Another container on the same network | Reachable | Blocked |

- Root in a container without capabilities could not remove the rules.
- After the guard was stopped, the MCP lost its network. It did not lose its protection.
- With an exception for one port on the host, only that port was reachable.

**Not tested:** Linux, Docker Desktop, IPv6 (the test network had no IPv6; the guard blocks it completely).

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Fixed on the owner's Mac (2026-12-25).** Colima's forwarder failed every IPv6 (AAAA) lookup. Colima now uses `1.1.1.1` and `8.8.8.8` (`network.dns` in `colima.yaml`). Still open: decide if the platform sets its own DNS servers for other machines. Original item: name lookup did not work in new containers with Colima's default DNS server | BE-40, INF-01 |
