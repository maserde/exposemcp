# Implementation plan: project structure

- **Date:** 2026-12-27 09:00 WIB
- **Status:** Accepted (2026-12-27)
- **Scope:** Folders and imports of the Hub, and a guide for contributors. No change for users, clients and stored data
- **Based on:** ENG-18 in [2026-12-27-0900-engineering-project-structure.md](../requirements/2026-12-27-0900-engineering-project-structure.md), ENG-13 and ENG-14

This plan says in which order we build. The decision says what we build. If they differ, the decision is right.

## Rules for every phase

- One branch for each phase, and small commits. Every commit builds and passes its tests (ENG-08).
- Files move with `git mv`. A move and a change of the content are separate commits where possible.
- Only imports, folders and the owner of a value change. Names of routes, codes, messages, log events, tables and commands stay the same.
- The work of a phase is split between Claude and ClickUp Brain (owner, 2026-12-27). Each part has its own files. Claude checks the result of Brain against the code and the tests before a commit.
- No other cleanup in passing (ENG-13). A bug that is found gets its own commit with a test.
- Tests move with their code and keep their expected values.

**Check at the end of every phase:**
1. `npm run check`, and `npm test` with `TEST_POSTGRES_URL`. The number of tests is not smaller than before.
2. The OpenAPI document is identical to the one before the phase.
3. All error codes, messages and log events are the same as before, compared with a script as in phase R1b.
4. The Relay builds, and the Docker image builds and starts.
5. WebStorm inspection of the changed files (ENG-09).

## Phases

### S1: `http/` imports no feature

**Finished on 2026-12-27.** Claude did 1.3, and ClickUp Brain did 1.1 and 1.2. All tests pass on SQLite, and the database tests also on PostgreSQL. The OpenAPI document, the routes and all texts and numbers in the code are the same as before. The servers have no own errors, so there is no `server-errors.ts`.

WebStorm inspection: two older findings stay. The `http://` address in `server/public-server.ts` is only used to read the hostname, and `reply.setCookie` in `login/login-routes.ts` needs no `await`.

| # | Work | From | To |
|---|---|---|---|
| 1.1 | Public server, owner routes and local server | `http/public-server.ts`, `http/owner-routes.ts` | `server/` |
| 1.2 | The constants and errors that only the servers use | `http/http-constants.ts`, `http/http-errors.ts` | `server/server-constants.ts`, `server/server-errors.ts`, if there are any |
| 1.3 | `requireFreshLogin`, its limit and its error, and the types of the session on a request | `login/` | `http/` |

1.3 is needed because `users` uses the check, and `login` uses `users`. In one of the two modules, it would be a cycle.

**Done when:** `http/` imports only `audit/` and its own files.

### S2: split `access/`

**Finished on 2026-12-27.** ClickUp Brain did 2.2, 2.3 and 2.5. Claude did the rest. `access/` does not exist any more, and only repositories contain queries. The checks have the same results as in S1.

Two details are different from the text below:

- The shared errors and constants were divided for all modules in one commit after 2.1, not in each step. So each later step was only a move.
- `credentialAccessDenied` belongs to `credentials`, because its repository and `mcp-endpoint` both use it. The new test helper `testing/start-access-hub.ts` is the shared setup of the tests from `access.test.ts`.

WebStorm inspection: only older findings in lines that did not change, such as the deprecated `Server` class of the MCP SDK in `mcp-endpoint.ts`.

One commit or more for each step. The order follows the imports, so each new module uses only parts that already exist.

| # | Module | Files from `access/` |
|---|---|---|
| 2.1 | `modules/access-grants/` | `mcp-access.ts`, divided into rules and SQL, and `access-schemas.ts` |
| 2.2 | `modules/users/` | `user-*.ts` |
| 2.3 | `modules/access-groups/` | `access-group-*.ts` |
| 2.4 | `modules/credentials/` | `credential-*.ts`, `api-key.ts`, `client-app.ts`, `client-connection.ts` |
| 2.5 | `modules/mcps/` | `mcp-repository.ts`, `mcp-routes.ts`, `mcp-service.ts` |
| 2.6 | `modules/auto-approval/` | `auto-approval*.ts` |
| 2.7 | `modules/me/` | `me-*.ts` |
| 2.8 | `modules/mcp-endpoint/` | `mcp-authorizer.ts`, `oauth-metadata-routes.ts`, and the folder `mcp-endpoint/` |

- Each step also moves its part of `access-errors.ts` and `access-constants.ts`. The errors are already in groups for each topic. The log events are in one group, and each goes to the module that logs it. After 2.8, both files and `access/` are gone.
- Schemas that the CLI or `me` use move to `<name>-schemas.ts` in the same step.
- In 2.1, functions with SQL keep the transaction as their parameter. A change of a user, its groups and its access stays one transaction.
- `access.test.ts` tests several topics. Each test goes to the module that it checks.

**Done when:** `access/` does not exist, and no service or file with rules contains a query (BE-14).

### S3: move the other features

**Finished on 2026-12-27.** Claude did the moves, because all of them change the same imports. At the same time, ClickUp Brain reviewed S2 and wrote the draft of the guide for S5. The checks have the same results as in S1, and WebStorm shows only older findings.

The response shapes of `relays`, `external-resources` and `integration-settings` are now in `*-schemas.ts` too (detail 4 of ENG-18). The errors and log events for a failed integration test stay in `settings/`, because `integrations/` and two modules use them.

| # | Work |
|---|---|
| 3.1 | `external-resources/`, `relays/`, `login/` and `activity/` move to `modules/` |
| 3.2 | `workos/`, `cloudflare/` and `loki/` move to `integrations/` |
| 3.3 | `relay-repository.ts` and `pairing-token-repository.ts` move from `db/` to `modules/relays/` |
| 3.4 | `integration-routes.ts` and `integration-service.ts` move from `settings/` to `modules/integration-settings/` |

### S4: remove the last cycles, and check the directions

**Finished on 2026-12-27.** Claude did this phase. No folders of the Hub import each other in both directions any more, also not through types. The checks have the same results as in S1.

- 4.3: the four errors are the group `setupNeededErrors` in `settings/settings-errors.ts`.
- 4.6: Biome is enough. The rules are in `biome-import-rules.json`, which `biome.json` includes. A new module may import no other module until the file allows it. 76 test imports proved the rules: every wrong direction was refused, and every allowed one passed.
- The review of S2 by ClickUp Brain found one rule that was still in a repository: the check for unknown access groups. It is now in `access-grants.ts`.

| # | Work | Removes |
|---|---|---|
| 4.1 | `mcp-address.ts` moves to `external-resources` | `mcps` and `external-resources` need it, and `mcp-endpoint` uses both |
| 4.2 | `external-resources` describes the list of MCPs that it needs in its own small interface, instead of importing `McpRepository` | `mcps` ↔ `external-resources` |
| 4.3 | The errors for a missing setup move from `setup/` to `settings/`, because four other folders use them | Imports of `setup/` from modules and `integrations/` |
| 4.4 | `UserProfile` is defined in `integrations/workos/`, which produces it | `workos` ↔ `users` |
| 4.5 | `ExternalResources` and `FoundResource` move to `integrations/`. `ExternalResourceType` moves to `db/`, next to its table | `workos`, `cloudflare` and `db` ↔ `external-resources` |
| 4.6 | `npm run check` refuses imports in a wrong direction | New cycles |

For 4.6, try `noRestrictedImports` of Biome with one rule set for each folder. `noImportCycles` finds only cycles of files, not of folders, and ignores imports of types by default. The check is proven with one wrong import for each direction, which must fail. If Biome is not enough, the owner decides about another tool.

**Done when:** the import directions of ENG-18 are true for all code outside of tests, and the check is part of `npm run check`.

### S5: guide for contributors

**Finished on 2026-12-27.** ClickUp Brain wrote the draft, and Claude checked it and tested its commands. Result: [2026-12-27-0945-project-structure-result.md](2026-12-27-0945-project-structure-result.md).

- `CONTRIBUTING.md`: setup, commands, a map of the folders, the import directions, and the steps to add a feature, with `modules/access-groups/` as the example. It links to `AGENTS.md` for the standards and does not repeat them.
- `README.md` links to it in "Development".
- A result document in `docs/implementations/`, with the audit numbers from before and after.

### S6: path alias with `@`

**Finished on 2026-12-27.** The owner chose the name of the package, such as `@exposemcp/hub/http/problem.ts`. The decision is ENG-19 in [2026-12-27-0943-engineering-import-alias.md](../requirements/2026-12-27-0943-engineering-import-alias.md).

Requested by the owner on 2026-12-27, as the last step of this refactoring. An import can name a file from the `src` folder of its package with an alias that starts with `@`, instead of a long relative path such as `../../http/problem.ts`.

It must work everywhere the code runs or is read: Node without a build step, the tests, TypeScript, Biome, WebStorm, the Docker image of the Hub and the built file of the Relay. The import directions of 4.6 must also be checked for imports with the alias. The way to do it is decided in this phase, and recorded as a decision.

## Not in this plan

| Item | Reason |
|---|---|
| The structure of `relay`, `shared` and `dummy-mcp` | No folders import each other, and the size is small |
| Tests that import Relay code in the Hub, and the other way round | They test both parts together. The import rules do not apply to tests |
| Splitting large files, such as `credential-repository.ts` with 679 lines | A different problem. It needs its own reason (ENG-13) |
| Classes with `HttpProblem` errors in services | Decided in ENG-14 |
| The console | It has no decision about its technology yet |

## Risks

| Impact | Risk | Protection |
|---|---|---|
| High | A moved access rule changes who can use a tool | No change of the content in the same commit, and all access tests stay |
| Medium | A transaction is divided in 2.1 | The transaction stays a parameter. Tests on SQLite and PostgreSQL |
| Medium | Conflicts with other branches | No feature work in the Hub during S1 to S3 |
| Low | Old documents name old paths | They describe their own date and stay. New documents use the new paths |
