# Backend: Launcher for MCP containers

- **Date:** 2026-12-25 18:42 WIB
- **Scope:** How MCP containers are started on a Relay machine, MVP
- **Related:** BE-05, BE-53

## Decisions

### BE-32. Only a separate Launcher container has the Docker socket

**Status:** Superseded by BE-53. There is no Launcher and no isolation. An MCP from an image uses `"command": "docker"` in `mcp.json`.
