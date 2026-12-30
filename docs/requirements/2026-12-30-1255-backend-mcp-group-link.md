# Backend: MCP group link

- **Date:** 2026-12-30 12:55 WIB
- **Scope:** One public address for the tools of an MCP tool group
- **Related:** BE-02, [BE-09](2026-12-25-1804-backend.md), BE-19, BE-21, [BE-39](2026-12-25-1903-backend-gemini-support.md), [BE-62](2026-12-26-1156-backend-access-groups.md), BE-84, BE-87, BE-93. Built, see the [result](../implementations/2026-12-30-1600-mcp-group-link-result.md)

## Decisions

### BE-100. An MCP tool group can have one public link

**Status:** Accepted

**Decision:** An **MCP group link** is one public MCP address for the tools of one MCP tool group. It is an option of the group and is off by default.

Example: the link of the group `monitoring` is `https://mcp-monitoring.example.com/mcp`. It offers `grafana_see-logs` and `datagrip_inspect-database`.

**The link:**
- The Hub creates the address when the link is enabled. The slug is the group name by default. It can be changed only while the link is disabled.
- The group can have a label, a readable text for people.
- Renaming the group does not change the link.
- Disabling the link stops it at once. The group and all access stay. The slug is saved, so enabling it again gives the same address.
- Each MCP keeps its own address (BE-39).

**The tools:**
- The link never gives access. A caller sees and calls only tools that are in the group **and** allowed for this caller (BE-19, BE-62).
- Tools of a hidden MCP are left out, and the Hub shows a warning. So hiding an MCP stops all public access to it, also after a change of its command or address (BE-84).
- The name of a tool is `<prefix>_<tool name>`. Each MCP in the group has a prefix. It is the MCP name by default and can be changed.
- A prefix follows the rules of an MCP name. It cannot contain `_`, so the first `_` always ends the prefix.
- Two MCPs in a group with an enabled link cannot have the same prefix. The Hub refuses the change until another prefix is chosen. Groups without an enabled link are not checked.
- A prefix changes only the names in this link.

**Why:** a person adds one address and logs in once, instead of once for each MCP. The group already holds the tools, so there is one list to maintain.

**Alternatives rejected:**
- A separate object with its own tool list: two lists to maintain. A link with other tools can use another group.
- The name "MCP Alias": sounds like a second name for one MCP, and "alias" already means an old name that still works (BE-90).
- Hidden MCPs work through the link: "hide" would no longer stop all public access.
- Refuse two MCPs with the same name: an MCP cannot be renamed (BE-84), so the owner would have to add it again and give all access again.
- Add the Relay name only when two names are equal: tool names would change when a second MCP is added.

**Risks:**
- **High:** a group that mixes MCPs lets text from one MCP, such as a log line, mislead the AI app into using a tool of another MCP. Keep groups small.
- **Medium:** some clients refuse tool names longer than 64 characters, and some count their own prefix too. An MCP name can use 40. A shorter prefix helps.

### BE-101. A client of the owner that connects to a group link gets the group

**Status:** Accepted

**Decision:** When the owner connects a client to a group link and clicks "Allow", the client gets the MCP tool group. It then follows the group: added and removed tools count from the next request.

**Rules:**
- Clients of users on the list and API keys do not change. They already follow their groups (BE-62). Other people are refused ([BE-103](2026-12-30-1300-backend-no-client-approval.md)).
- The consent page shows the group and its tools.
- Before a group is saved, the Hub shows how many users, API keys and clients the change affects.

**Why:** the group stays the only list of tools, and works in the same way for everybody.

**Alternatives rejected:**
- Copy the current tools to the client: later changes need one more step for each client, and removed tools stay allowed for the client.
- Allow each MCP one by one: removes most of the benefit of one link.

**Risks:**
- **Medium:** a tool that is added to the group by mistake reaches all its clients at once.
- **Medium:** a person with `mcp_tool_groups.manage` can change which tools a client of the owner gets through a group. They can add only tools that they can use themselves (BE-87).

### BE-102. Details of the group link

**Status:** Accepted

- **Who can change it:** the action `mcp_tool_groups.manage` (BE-88) covers the link, slug, label and prefixes. It needs no new action, because the link shows only MCPs that are already exposed and tools that are already allowed.
- **Offline MCPs:** the list leaves out the tools of an offline MCP and still shows the others. A call to an offline MCP gets the normal error.
- **Long names:** the Hub warns when a full tool name has more than 64 characters. It never shortens a name.
- **Logs:** the audit log and the activity save the real MCP and tool, and also the group.
- **Other addresses:** a client that has the group can also use its tools at the addresses of the single MCPs, because access adds up (BE-62).
- **Removed group:** when the owner removes the group from a client, it comes back only with a new "Allow" ([BE-103](2026-12-30-1300-backend-no-client-approval.md)).

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | Test a group link with Gemini, Claude and ClickUp Brain. Claude Code works | BE-100 |
| 2 | Check the limit for tool names in Gemini | BE-102 |

## References

- [Tool names over 64 characters in Claude Code](https://www.drupal.org/node/3528937)
- [MCP proposal for the format of tool names (SEP-986)](https://modelcontextprotocol.io/seps/986-specify-format-for-tool-names)
