# Engineering: project name

- **Date:** 2026-12-26 03:30 WIB
- **Scope:** Name of the project in texts, code, packages and paths
- **Supersedes:** part of BE-54 in [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md)
- **Superseded by:** [2026-12-26-0400-backend-relay-npx.md](2026-12-26-0400-backend-relay-npx.md) (part of ENG-11), [2026-12-26-0600-infrastructure-release.md](2026-12-26-0600-infrastructure-release.md) (image name in ENG-11)
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decision

### ENG-11. The project is called ExposeMCP

**Status:** Accepted, partly superseded by BE-58

**Decision:** The name is **ExposeMCP** in texts and `exposemcp` in code, packages and paths. The description is "a self-hosted MCP gateway to reach private MCP servers safely over the internet".

| Part | Old name | New name |
|---|---|---|
| Packages | `@mcp-platform/hub`, `relay`, `shared`, `dummy-mcp` | `@exposemcp/hub`, `relay`, `shared`, `dummy-mcp` |
| Docker image | `mcp-platform/hub` | `exposemcp/hub` |
| Compose project | `mcp-platform` | `exposemcp` |
| Data folder of the Relay | `~/.mcp-relay` | `~/.exposemcp` |
| Service on macOS | `dev.mcp-platform.relay` | `dev.exposemcp.relay` |
| Service on Linux | `mcp-platform-relay.service` | `exposemcp-relay.service` |
| New Cloudflare tunnels | `mcp-platform-<id>` | `exposemcp-<id>` |

**Rules:**
- The parts are still called Hub and Relay, and the commands are still `hub` and `relay`.

  > **Superseded by BE-58 (2026-12-26):** The commands of the Relay start with `npx @exposemcp/relay`.

- Older documents keep the old name. Read "MCP platform" as ExposeMCP there.
- A tunnel that exists already keeps its name, because the Hub saved it.

**Why:** the name says at once what the project does. "MCP platform" was only a working title.

**Checked on 2026-12-26:** no npm package, npm scope, GitHub user or GitHub repository with this name was found, and no domain record for `.com`, `.dev` and `.io`. Trademarks were not checked. The names are not reserved yet.

**Alternatives rejected:**
- `mcptail`: an npm package for MCP traffic has this name.
- `slashmcp`: another MCP project has this name.
- `mcp-gateway`: the name of a product category, and taken on npm and GitHub.
- `mcptls`: promises encryption, which Cloudflare does here.
- `mcpslash`, `mcpknob`, `expose-mcp`: free, but less clear or easier to confuse.

**Risk:**
- **Low:** "expose MCP" is a common phrase, so the project is harder to find with a search engine. The description contains "MCP gateway" for this reason.
