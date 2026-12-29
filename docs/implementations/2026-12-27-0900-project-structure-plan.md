# Implementation plan: project structure

- **Date:** 2026-12-27 09:00 WIB
- **Status:** Accepted (2026-12-27). All phases finished, see the [result](2026-12-27-0945-project-structure-result.md)
- **Scope:** Folders and imports of the Hub, and a contributor guide. No change for users, clients and stored data
- Related: ENG-18, ENG-19, ENG-13, ENG-14

## Rules used

- One branch per phase, small commits that build and pass (ENG-08). Move files with `git mv`, separate from content changes where possible.
- Only imports, folders and the owner of a value change. Route names, codes, messages, log events, tables and commands stay the same.
- Work split between Claude and ClickUp Brain, and Claude checks Brain's result before a commit.
- **Check at the end of each phase:** `npm run check` and `npm test` with `TEST_POSTGRES_URL` with no fewer tests, identical OpenAPI document, identical codes, messages and log events, Relay build and Docker image start, and WebStorm (ENG-09).

## Phases (all finished 2026-12-27)

| Phase | What was done |
|---|---|
| S1 | `http/` imports only `audit/` and itself. Servers moved to `server/`. `requireFreshLogin` and session types moved to `http/` (to avoid a `users`/`login` cycle). There is no `server-errors.ts` |
| S2 | `access/` was split into modules (2.1 to 2.8): `access-grants`, `users`, `mcp-tool-groups`, `credentials`, `mcps`, `auto-approval`, `me`, `mcp-endpoint`. Only repositories contain queries, and a user change with its groups and access stays one transaction. `credentialAccessDenied` belongs to `credentials`. `testing/start-access-hub.ts` is the shared test setup |
| S3 | `external-resources`, `relays`, `login`, `activity` to `modules/`. `workos`, `cloudflare`, `loki` to `integrations/`. Relay repositories from `db/` to `modules/relays/`. Integration routes and service to `modules/integration-settings/`. Shared response shapes are in `*-schemas.ts` |
| S4 | No folder cycles, also not through types. `setupNeededErrors` is in `settings/settings-errors.ts`. `UserProfile` is in `integrations/workos/`. `npm run check` refuses wrong directions with Biome (`biome-import-rules.json`, included by `biome.json`). A new module may import no other module until the file allows it |
| S5 | `CONTRIBUTING.md` (setup, commands, folders, import directions, add a feature with `modules/mcp-tool-groups/`), linked from `README.md` |
| S6 | Imports from other folders use the package name, such as `@exposemcp/hub/http/problem.ts` (ENG-19) |

## Not in this plan

- The structure of `relay`, `shared` and `dummy-mcp`: no folder cycles, small size.
- Tests that import Relay code in the Hub and the other way: import rules do not apply to tests.
- Splitting large files such as `credential-repository.ts`: needs its own reason (ENG-13).
- Classes with `HttpProblem` errors in services: decided in ENG-14.
- The console: no technology decision yet.
