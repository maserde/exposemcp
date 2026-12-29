# Result: custom roles and MCP tool groups

- **Date:** 2026-12-28 17:06 WIB
- **Status:** Finished. Released with version 0.6.0
- **Plan:** [2026-12-28-1545-custom-roles-plan.md](2026-12-28-1545-custom-roles-plan.md) (BE-86 to BE-89), and the new name of BE-90

The owner can create roles from 18 actions, and give one to a person. People with a role use the API after login, because the console has no pages yet. Nobody can give actions or MCP tools that they do not have. "Access group" is now "MCP tool group".

## Differences from the plan

- The rename (BE-90) was added. It has its own migration, `010_mcp_tool_groups`.
- The security review led to stricter rules, which are now in BE-87.
- An invitation checks the role first and calls WorkOS after the database transaction. SQLite has one connection, so a slow answer of WorkOS would stop the whole Hub.
- The database checks run with the state after locking the rows, so two requests at the same time cannot get around a limit. The lock order is users, roles, credentials, MCP tool groups.

## Security review

GPT-6.2 Sol wrote the code through ClickUp Brain. Claude Fable 5.2 reviewed it, and Claude Opus checked each finding. Findings 1 to 4 have a test that fails with the old code.

| # | Finding | Severity | Result |
|---|---|---|---|
| 1 | The clients of the owner were not protected before the first console login of the owner | Medium | Fixed: recognized by the saved email until then |
| 2 | Tools from a group could be copied into direct access by a person who does not have them | Medium | Fixed: direct access is compared only with direct access |
| 3 | An unknown saved action was ignored when a limited person gave or changed the role | Low | Fixed: refused |
| 4 | Adding and removing an old email of a listed person blocked their clients | Low | Fixed: clients linked to another entry are not touched |
| 5 | Errors and the answer of a role assignment show names without the matching `read` action | Low | Accepted (BE-87) |
| 6 | A key gets a tool that the owner adds later to its group | Low | Accepted (BE-87) |

The rename came after this review. It did not change the rules, and the same tests check the limits through the old and the new path.

## Behavior to know

- **After the update,** the API has only the new field names and error codes, for example `mcpToolGroupIds`. The old paths and commands work.
- **Going back to an older version** needs the copy that the Hub saves before the migration.

## Checks

- 435 tests passed with PostgreSQL 17, and 0 failed. One PostgreSQL-only test is skipped in the SQLite group. `npm run check` passed.
- WebStorm (ENG-09): no errors. Kept: warnings about SQL without a data source, about `await` for `reply.header` and `reply.setCookie` of Fastify, and two older ones about regular expressions in a test.
- The migrations were tested with the Docker image on a copy of a real Hub database from 0.5.0. All existing rows stayed the same, and the API gave the same answers for Relays, MCPs, tools, users, clients, keys, groups and integrations. A group with a person and a key, created for the test, also stayed the same.
- Going back to 0.5.0 with the saved copy worked. Without it, 0.5.0 refuses to start.

## Not verified

- A real person with a custom role, with real WorkOS and Cloudflare Tunnel.
