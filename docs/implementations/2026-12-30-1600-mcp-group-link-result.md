# Result: MCP group link

- **Date:** 2026-12-30 16:00 WIB
- **Status:** Built and tested, also with Claude Code. Released with version 0.8.0
- **Plan:** [2026-12-30-1300-mcp-group-link-plan.md](2026-12-30-1300-mcp-group-link-plan.md) ([BE-100 to BE-102](../requirements/2026-12-30-1255-backend-mcp-group-link.md))

One public address offers the tools of an MCP tool group. `hub mcp-tool-groups link enable <group>` turns it on and creates the DNS record, and `link disable` turns it off.

## Differences from the plan

- Several values of one CLI option can be separated by commas ([BE-105](../requirements/2026-12-30-1600-backend-cli-several-values.md)). This was added during the work.
- The warnings about hidden MCPs, long names and mixed groups are in the CLI. The API returns only the hidden MCPs.

## Security review

No open finding. Checked in the code and with tests:

- Each request needs an enabled link, a valid credential, a tool in the group, and access of the caller to this tool. One query reads all of this.
- A refused call gives the same answer for a tool outside the group, a hidden MCP and an unknown prefix. It does not show if an MCP is online.
- A token of an MCP is refused at a group link, and the reverse.
- "Allow" and turning off the link cannot overlap: the client gets the group only while the link is on.
- When a person is added to the users list, their old clients lose their own MCP tool groups too.

## Behavior to know

- A blocked app that registers again stays blocked, and its new registration is no longer saved. This is also true at the address of a single MCP.
- When Cloudflare fails, the change of the link is saved and recorded in the audit log, and the command shows the error. Run the same command again.
- The migration `017_mcp_group_links` adds columns and one table. It changes no access.

## Checks

- 857 tests: 856 passed and 0 failed, with PostgreSQL 17 and Keycloak 26.8.4. One PostgreSQL test is always skipped. `npm run check` passed.
- This run used `--test-concurrency=3`. Two earlier runs on a very busy computer had failures from time limits in other tests: an API key that lives 150 ms, and Relay commands with a limit of 5 seconds. These tests passed alone.
- WebStorm (ENG-09): no error in the changed files. Kept: warnings about SQL without a data source in tests.

## Live test

Claude Code used the development setup (INF-12) with Keycloak 26.8.4 and a real Cloudflare account. The group had two test MCPs.

| Check | Result |
|---|---|
| Connection of the owner to the link, after "Allow" | Passed. The client got the group and no single MCP |
| Call of a tool with the same name on both MCPs | Passed. Each call reached its own MCP |
| Activity and audit log | Passed. Both name the MCP, the tool and the group |
| A tool set is changed while the app is connected | Passed, after a reconnect in Claude Code |
| Link off | Passed. The DNS record is deleted, and Cloudflare answers with HTTP 530 |
| Link on again | Passed. Same address with a new DNS record |

Before the owner had logged in to the new Hub once, the consent page refused the connection and said so. This rule is not new.

## Not verified

- Gemini, Claude and ClickUp Brain.
- The limit for long tool names. The test tools have short names.
- A group link on a real Hub.

## Update of a real Hub

A Hub and a Relay went from 0.7.0 to 0.8.0 on 2026-12-30. The Hub saved a copy of its database first. It was healthy after the update, the MCPs that were online before came online again, and a tool call of a connected app worked.
