# Backend: MCPs from container images

- **Date:** 2026-12-25 18:53 WIB
- **Scope:** How `mcp.json` describes an MCP that is published as a container image, MVP

## Decisions

### BE-35. Container images use an `image` field, and `docker` commands are refused

**Status:** Superseded by BE-53. There is no `image` field. An MCP from an image uses `"command": "docker"`.
