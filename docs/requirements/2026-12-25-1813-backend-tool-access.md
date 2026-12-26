# Backend: tool access control in the Hub

- **Date:** 2026-12-25 18:13 WIB
- **Scope:** Which tools of an MCP a credential can see and call, MVP
- **Supersedes:** none. Extends BE-09 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** [2026-12-25-1818-backend-tool-changes.md](2026-12-25-1818-backend-tool-changes.md) (part of BE-19), [2026-12-26-1156-backend-access-groups.md](2026-12-26-1156-backend-access-groups.md) (part of BE-19)

## Context

BE-09 gives each credential a list of allowed MCPs. Some MCPs mix safe and dangerous tools, so access to a whole MCP is often too broad. Example: a client may read database schemas, but must not run SQL.

## Decisions

### BE-19. The Hub controls access per tool

**Status:** Accepted, partly superseded by BE-21 and BE-62

**Decision:** The Relay reports and offers all tools of an MCP. The Hub decides which tools each credential can use. A tool that is not allowed is both hidden and blocked:

> **Superseded by BE-62 (2026-12-26):** For a client of a user on the list, the tools of the user count. Hiding and blocking stay the same.

- **Hidden:** the Hub removes it from the `tools/list` response.
- **Blocked:** the Hub rejects a `tools/call` for it and does not send the call to the Relay.

**Why:** Access rules stay in one central place, the same MCP can give different clients different tools, and the Relay needs no knowledge of clients.

**Alternative rejected:** Filter tools on the Relay, because the rules would be spread over many machines.

**Details (Accepted 2026-12-25):**
- Hiding is not a security control. A client can call a tool by name without listing it, so the Hub checks every call.
- When an MCP is given to a credential, all its current tools are allowed by default. Tools that appear later stay blocked until the owner allows them.

  > **Superseded by BE-21 (2026-12-25):** This is still the default, but the owner can choose per credential to also include future tools.

- A rejected call looks the same as a call to an unknown tool, and is written to the audit log.
- The Hub also checks access to MCP resources and prompts, at MCP level.
- When access changes, connected clients may show an old tool list until they refresh. The block applies immediately.

**Consequences:**
- The Hub must read and understand MCP messages. It cannot be a simple stream proxy.
- The Hub must support the message formats of every protocol version it exposes.

**Risks:**
- **High:** some tools can do the work of other tools. A terminal tool, or a generic tool that runs other tools by name, can bypass the restriction. The dashboard should warn about them.
- **Medium:** this does not protect against a compromised Hub, because the Relay offers all tools.
