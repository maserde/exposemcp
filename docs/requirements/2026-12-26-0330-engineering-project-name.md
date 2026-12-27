# Engineering: project name

- **Date:** 2026-12-26 03:30 WIB
- **Scope:** Name of the project in texts, code, packages and paths
- **Related:** BE-54, BE-58, INF-08

## Decision

### ENG-11. The project is called ExposeMCP

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

| Part | Name |
|---|---|
| Packages | `@exposemcp/hub`, `relay`, `shared`, `dummy-mcp` |
| Docker image | `ghcr.io/maserde/exposemcp-hub` (INF-08) |
| Compose project | `exposemcp` |
| Data folder of the Relay | `~/.exposemcp` |
| Service on macOS | `dev.exposemcp.relay` |
| Service on Linux | `exposemcp-relay.service` |
| New Cloudflare tunnels | `exposemcp-<id>`. A tunnel that existed before keeps its old name, because the Hub saved it |

The parts are still called Hub and Relay.

**Why:** the name says at once what the project does. The old name, "MCP platform", was only a working title.

**Checked on 2026-12-26:** no npm package, npm scope, GitHub user or GitHub repository with this name was found, and no domain record for `.com`, `.dev` and `.io`. Trademarks were not checked.

**Alternatives rejected:**
- `mcptail`: an npm package for MCP traffic has this name.
- `slashmcp`: another MCP project has this name.
- `mcp-gateway`: the name of a product category, and taken on npm and GitHub.
- `mcptls`: promises encryption, which Cloudflare does here.
- `mcpslash`, `mcpknob`, `expose-mcp`: free, but less clear or easier to confuse.

**Risk:**
- **Low:** "expose MCP" is a common phrase, so the project is harder to find with a search engine. The description contains "MCP gateway" for this reason.
