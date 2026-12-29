# Backend: MCP tool groups

- **Date:** 2026-12-26 11:56 WIB
- **Scope:** What decides which tools a user or an API key can use
- **Related:** [BE-90](2026-12-28-1643-backend-mcp-tool-groups.md) (the name; the old name was "access group"), BE-09, BE-19, BE-21, BE-60. Built in phase 7, see the [result](../implementations/2026-12-26-1242-phase-7-result.md)

## Decision

### BE-62. Access belongs to the user, and comes from MCP tool groups and direct access

**Status:** Accepted

**Decision:** An **MCP tool group** is a named set of MCPs and tools. It can be given to users and to API keys. There is only this one kind of group.

```text
client of a user on the list → user → tools from MCP tool groups + tools from direct access
API key → tools from MCP tool groups + tools from direct access
```

**Rules:**
- A user or a key can have several MCP tool groups. The result is the sum. There is no rule that denies a tool.
- Access is set per tool, in MCP tool groups and in direct access.
- An MCP that is added without a choice of tools gives all its current tools. Tools that appear later stay blocked, unless "include future tools" is on for that MCP (BE-21).
- All clients of a user on the list have exactly the access of the user. No tools are copied to the client. The owner can block one client, but not give it more or less.
- A change of a group or a user counts from the next request.
- When a client was approved by hand and its person is added to the list, the access of the user replaces that approval. The Hub warns when this removes something.
- The clients of the owner, and of people who are not on the list, keep their own access per client.

**Why:** one place answers "what can this person use?", and one change reaches all their clients. With a copy on each client, the list of the user and the copies could become different.

**Alternatives rejected:**
- Groups of people that point to sets of access: a second level that is useful only with many people. It can be added later.
- Groups for whole MCPs only: too broad for MCPs that can run commands or read data.
- Different access for each client of one user: two places would decide.

**Risks:**
- **High:** some tools can do the work of others, such as a terminal or a general API tool (BE-19). Allowing one of them can make the limits on other tools useless. The console should warn about them.
- **Medium:** one wrong change of a group affects all its users and keys. The console should show who is affected before saving.
