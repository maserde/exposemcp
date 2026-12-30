# Backend: Gemini support and MCP addresses

- **Date:** 2026-12-25 19:03 WIB
- **Scope:** What the Hub needs so that Gemini works, and the public address of each MCP, MVP
- **Related:** BE-09, BE-18, BE-41, BE-46

## Context

The comments in the older gateway describe three behaviors of Gemini. They were not tested again for this document.

1. Gemini keeps one account link per host, so several MCPs on one host do not work together.
2. Gemini sends old session IDs again, and must not get a 404 for them.
3. Gemini expects a session ID in the response, also from a server without sessions.

## Decisions

### BE-38. Gemini is a supported client

**Status:** Accepted

**Decision:** The Hub must work with Gemini in the same way as with Claude and ClickUp Brain.

**Rules:**
- An unknown or old session ID is never a reason to reject a call from a valid credential. The credential always decides the access, never the session ID.
- The Hub returns a session ID when a client on an older protocol revision sends none.
- Automatic tests cover these behaviors.

### BE-39. Every exposed MCP has its own hostname

**Status:** Accepted

**Decision:** Each exposed MCP gets its own hostname, for all clients. The Hub has one more hostname, and so has each enabled MCP group link ([BE-100](2026-12-30-1255-backend-mcp-group-link.md)).

| Address | Used for |
|---|---|
| `https://hub.example.com` | Console, API, Relay connections |
| `https://mcp-grafana.example.com/mcp` | The Grafana MCP |
| `https://mcp-monitoring.example.com/mcp` | The link of the MCP tool group `monitoring` |

**Why:** one rule works for every client, including Gemini. The Hub creates the hostname and DNS record through the Cloudflare API (BE-18), so the owner has no extra work. The free Cloudflare certificate covers one level below the domain.

**Alternatives rejected:**
- One shared hostname with a path for each MCP: does not work with Gemini when it uses several MCPs.
- A shared hostname, and an own hostname only for Gemini: two addresses for the same MCP, and more to explain and test.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | Test an old session ID and a long call with a real Gemini account. Login, two MCPs at the same time and tool calls to both passed on 2026-12-25 | BE-38, BE-39 |
