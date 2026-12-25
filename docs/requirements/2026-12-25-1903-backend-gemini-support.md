# Backend: Gemini support and MCP addresses

- **Date:** 2026-12-25 19:03 WIB
- **Scope:** What the Hub needs so that Gemini works, and the public address of each MCP, MVP
- **Supersedes:** part of BE-09 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md). Extends BE-18 in [2026-12-25-1810-backend-integrations.md](2026-12-25-1810-backend-integrations.md)
- **Superseded by:** none

## Context

The older gateway already contains special handling for Gemini. Its comments describe three behaviors:

1. Gemini keeps one account link per host, so several MCPs on one host do not work together.
2. Gemini sends old session IDs again, and must not get a 404 for them.
3. Gemini expects a session ID in the response, also from a server without sessions.

These come from the comments in the current code. They were not tested again for this document.

## Decisions

### BE-38. Gemini is a supported client

**Status:** Accepted

**Decision:** The Hub must work with Gemini, in the same way as with Claude and ClickUp Brain. An MCP is not moved to the new platform for Gemini until it works there.

**Rules:**
- An unknown or old session ID is never a reason to reject a call from a valid credential. Access is always decided by the credential, never by the session ID.
- The Hub returns a session ID when a client on an older protocol revision sends none.
- These behaviors are covered by automatic tests.

### BE-39. Every exposed MCP has its own hostname

**Status:** Accepted

**Decision:** Each exposed MCP gets its own hostname, for all clients. The Hub has one more hostname for the dashboard, its API and the Relay connections.

| Address | Used for |
|---|---|
| `https://hub.example.com` | Dashboard, API, Relay connections |
| `https://mcp-grafana.example.com/mcp` | The Grafana MCP |
| `https://mcp-datagrip.example.com/mcp` | The DataGrip MCP |

**Why:** One rule works for every client, including Gemini. The Hub creates the hostname and DNS record through the Cloudflare API (BE-18), so it is no extra work for the owner. The free Cloudflare certificate covers one level below the domain.

**Alternatives rejected:**
- One shared hostname with a path for each MCP: does not work with Gemini when it uses several MCPs.
- A shared hostname, and an own hostname only for Gemini: two addresses for the same MCP, and more to explain and test.

**WorkOS:** its docs allow one wildcard in the first part of a hostname, with text before it, such as `https://mcp-*.example.com/mcp`. One entry could then cover every MCP. This must be enabled in the WorkOS environment (open item 4 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)). Without it, the Hub adds each address through the API.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Partly closed (2026-12-25).** Passed with a real Gemini account: login, two MCPs at the same time, and tool calls to both. Still open: an old session ID and a long call. Original item: Test with a real Gemini account: two MCPs at the same time, login, an old session ID and a long call | BE-38, BE-39 |
| 2 | **Closed (2026-12-25).** One WorkOS entry `https://mcp-*.<domain>/mcp` works for all MCP hostnames, tested in a staging environment | BE-39 |

## References

- [WorkOS: wildcard Resource Indicators](https://workos.com/docs/authkit/mcp.md)
