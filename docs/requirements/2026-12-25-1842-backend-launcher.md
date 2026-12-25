# Backend: Launcher for MCP containers

- **Date:** 2026-12-25 18:42 WIB
- **Scope:** How MCP containers are started on a Relay machine, MVP
- **Supersedes:** part of BE-05 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** [2026-12-25-1910-backend-container-network.md](2026-12-25-1910-backend-container-network.md) (part of BE-32), [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-32)

## Context

Each stdio MCP runs in its own container (BE-05), so something must control Docker. Access to the Docker socket is close to full control of the Docker host, including its files. The Relay handles data from the internet and from MCPs that the owner did not write.

## Decisions

### BE-32. Only a separate Launcher container has the Docker socket

**Status:** Superseded by BE-53

**Decision:** A small container, the Launcher, starts MCP containers for the Relay. The Relay has no access to the Docker socket. The Launcher accepts only a few fixed operations and safe settings, and uses the `dockerode` library.

**Rules:**
- It can only start, stop and list MCP containers, and connect the Relay to their input and output.

  > **Superseded by BE-40 (2026-12-25):** The Launcher also starts and stops one guard container for each MCP.

- It manages only containers that it created itself.
- It always refuses host folders, privileged mode, extra Linux capabilities, the host network and the Docker socket.

  > **Superseded by BE-40 (2026-12-25):** The guard container gets `NET_ADMIN` and `NET_RAW`. MCP containers still get no extra capabilities.

- It has no public address and no connection to the Hub.

**Why:** A bug in the Relay can then start only restricted containers. It also protects BE-17: with the Docker socket, the Relay could start a container with the owner's files and so bypass host approval.

**Alternatives rejected:**
- The Relay uses the Docker socket directly: simpler, but a serious bug gives full Docker control.
- All MCPs run inside the Relay container: breaks BE-05, because MCPs could read each other's secrets.

**Details (Accepted 2026-12-25):**
- The Relay and Launcher talk over a Unix socket on a shared volume, so no network port is open.
- Containers have a limit for memory, CPU and number of processes.
- The Relay uses the MCP SDK (BE-28) with its own small transport for the container's input and output, because the SDK's stdio transport starts local processes.

**Consequences:**
- One more container to build and secure.
- MCP secrets pass through the Launcher when a container starts.

**Risk:**
- **High:** the Launcher itself has full Docker control. Keep it small, and check every setting against a list of allowed values, not a list of forbidden ones.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Closed by BE-36** ([2026-12-25-1855-backend-mcp-packages.md](2026-12-25-1855-backend-mcp-packages.md)). Original item: Choose the container image for `npx` and `uvx` MCPs, and how packages are cached for a fast start | BE-32 |
| 2 | **Closed by BE-35** ([2026-12-25-1853-backend-mcp-image-entries.md](2026-12-25-1853-backend-mcp-image-entries.md)). Original item: Many published `mcp.json` examples use `"command": "docker"`. Decide how the Relay handles these entries | BE-04, BE-32 |
| 3 | **Tested, passed (2026-12-25).** Design accepted in BE-40 ([2026-12-25-1910-backend-container-network.md](2026-12-25-1910-backend-container-network.md)). Original item: Test how to block access to the host and private network from an MCP container, but still allow the internet | BE-05, BE-32 |
