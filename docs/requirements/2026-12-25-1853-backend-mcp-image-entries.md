# Backend: MCPs from container images

- **Date:** 2026-12-25 18:53 WIB
- **Scope:** How `mcp.json` describes an MCP that is published as a container image, MVP
- **Supersedes:** none. Extends BE-04 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md) and BE-32 in [2026-12-25-1842-backend-launcher.md](2026-12-25-1842-backend-launcher.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-35)

## Context

Many published examples start an MCP with `"command": "docker"` and `docker run` arguments. The Relay cannot run Docker, because only the Launcher controls it (BE-32). The arguments can also contain unsafe settings, such as `-v /:/host`.

## Decisions

### BE-35. Container images use an `image` field, and `docker` commands are refused

**Status:** Superseded by BE-53

**Decision:** An MCP from a container image is described with our own `image` field:

```json
{
  "mcpServers": {
    "github": {
      "image": "ghcr.io/github/github-mcp-server",
      "env": { "GITHUB_TOKEN": "${GITHUB_TOKEN}" }
    }
  }
}
```

An entry with `"command": "docker"` is not started. The error shows the matching `image` entry to copy. If the arguments contain a setting that is not allowed, the error names it and says why.

**Rules:**
- An entry has exactly one of `command`, `url` or `image`.
- `args` can be used with `image` for arguments of the MCP itself, not for Docker.
- The Relay never runs a `docker` entry that it understood only partly. The suggestion is only text for the owner to check.
- One wrong entry does not stop the other MCPs.

**Alternatives rejected:**
- Only refuse, without help: published examples would be hard to use.
- Translate `docker run` automatically: we would have to support Docker's arguments, and could misread some.

**Consequence:** Pasted `docker` examples need a small manual change.
