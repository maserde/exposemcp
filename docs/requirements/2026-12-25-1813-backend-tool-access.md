# Backend: tool access control in the Hub

- **Date:** 2026-12-25 18:13 WIB
- **Scope:** Which tools of an MCP a credential can see and call, MVP
- **Related:** BE-09, BE-21, BE-59, BE-62

## Decisions

### BE-19. The Hub controls access per tool

**Status:** Accepted

**Decision:** The Relay reports and offers all tools of an MCP. The Hub decides which tools each credential can use. For a client of a user on the list, the tools of the user count (BE-62). A tool that is not allowed is both hidden and blocked:

- **Hidden:** the Hub removes it from the `tools/list` response.
- **Blocked:** the Hub rejects a `tools/call` for it and does not send the call to the Relay.

**Why:** Some MCPs mix safe and dangerous tools. For example, a client may read database schemas, but must not run SQL. The rules stay in one place, and the Relay needs no knowledge of clients.

**Alternative rejected:** Filter tools on the Relay, because the rules would be spread over many machines.

**Rules:**
- Hiding is not a security control. A client can call a tool by name without listing it, so the Hub checks every call.
- Which tools are allowed by default, and what happens with new tools, is in BE-21.
- A rejected call looks the same as a call to an unknown tool, and is written to the audit log.
- Access to MCP resources and prompts is checked at MCP level. The Hub offers only tools now, so this is not built.
- When access changes, the block applies immediately. Connected clients may show an old tool list until they refresh.

**Consequence:** The Hub must read and understand MCP messages, in the format of every protocol version it exposes. It cannot be a simple stream proxy.

**Risks:**
- **High:** some tools can do the work of other tools. A terminal tool, or a generic tool that runs other tools by name, can bypass the restriction. The console should warn about them.
- **Medium:** this does not protect against a compromised Hub, because the Relay offers all tools.
