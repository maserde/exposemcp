# Implementation plan: MCP group link

- **Date:** 2026-12-30 13:00 WIB
- **Status:** Proposed
- **Scope:** Hub, its API and the `hub` CLI. The console pages are not included. The Relay does not change
- **Related:** BE-100 to BE-102 in [the decisions](../requirements/2026-12-30-1255-backend-mcp-group-link.md)

BE-102 is still Proposed. It must be accepted together with this plan. The [plan for clients without approval](2026-12-30-1300-no-client-approval-plan.md) is built first.

## Technical choices

- **Storage:** migration `017_mcp_group_links`. `mcp_tool_groups` gets `label`, `link_hostname` (unique) and `link_enabled`. Prefixes that differ from the MCP name are in their own table, because `replaceAccess` deletes and writes the MCP rows of a group at every change.
- **API:** `PATCH /api/v1/mcp-tool-groups/{id}` gets the optional fields `label`, `link` (`enabled`, `slug`) and `prefixes`. The response also shows the URL, the MCPs that are left out, and `clientCount`. `expectedAccess` keeps its shape (BE-70).
- **Hostnames:** one check for MCPs, groups and the Hub, in both directions. The database cannot check two tables, so the check and the save must not overlap with another change. `PublicAddresses` creates and removes the DNS record as for an MCP.
- **One target for each request:** the authorizer finds an MCP or a group by hostname. The token audience, the metadata documents and the consent page use the same target.
- **Access:** the allowed tools for a group link are read with one query for all its MCPs, not one query for each MCP. The existing rules for one MCP stay in one place.
- **Calls:** the Hub splits the name at the first `_`, finds the MCP by its prefix, and then uses the existing call path. The check uses the exact tool name.
- **Clients:** clients of the owner can get MCP tool groups. The tables already allow it, but the API accepts groups only for API keys now.

## Phases

Every commit builds and passes (ENG-08). All phases are released together.

### G1: the group settings

- Migration, label, slug, prefixes, and the checks for equal prefixes and used hostnames.
- **Done when:** the migration and the checks pass on SQLite and PostgreSQL, and a change of the group's MCPs keeps the prefixes.

### G2: groups for clients

- Clients can get MCP tool groups, with the limits of BE-87. `callAccess` and the responses include them.
- **Done when:** tests show that a client of the owner gets the tools of its group, and a change of the group counts from the next request.

### G3: the link

- Authorizer, OAuth, `tools/list`, `tools/call`, cancel, progress, audit log and activity for a group link.
- **Done when:** tests refuse each of these: a tool outside the group, a tool in the group that the caller may not use, a tool of a hidden MCP, a disabled link, and a token of an MCP at a group link and the reverse. One offline MCP does not break the others.

### G4: connecting

- The consent page shows the group and its tools. A client of the owner gets the group (BE-101).
- **Done when:** the first connection works, and a blocked or limited client keeps its state.

### G5: public address, CLI and documents

- DNS records, `hub addresses`, and `hub mcp-tool-groups link enable|disable <group>` with options for the slug and prefixes. The CLI warns about hidden MCPs, long names and mixed groups, and shows who a change affects.
- Update the [credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md), `README.md` and `manual/`.
- WebStorm inspection (ENG-09), a security review, a test with real clients, and the result document.

## Risks

| Impact | Risk | Protection |
|---|---|---|
| **High** | The link gives a tool that the caller may not use | The refusal tests of G3, and a security review |
| **High** | A change of the authorizer breaks the addresses of single MCPs | The existing tests stay unchanged and must pass |
| **Medium** | A prefix sends a call to the wrong MCP | Equal prefixes are refused, and tests use two MCPs with the same tool name |
| **Low** | An older Hub version cannot use the new database | The Hub saves a copy before a migration |
