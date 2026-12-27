# Engineering: project structure

- **Date:** 2026-12-27 09:00 WIB
- **Scope:** Folders in all packages, mainly in the Hub, and which folder may import which
- **Supersedes:** part of ENG-14 in [2026-12-26-1929-engineering-errors-and-messages.md](2026-12-26-1929-engineering-errors-and-messages.md), and two statements about folders in the [refactoring plan](../implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md). Extends ENG-06 in [2026-12-25-1917-engineering-repository.md](2026-12-25-1917-engineering-repository.md) and BE-29 in [2026-12-25-1837-backend-web-framework.md](2026-12-25-1837-backend-web-framework.md)
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Context

The goal of the owner: a programmer who knows TypeScript recognizes the structure and finds the right file quickly.

An audit at revision `368ba46` checked the structure. ClickUp Brain made a second, independent audit. The base is good: npm workspaces, strict TypeScript, tests next to the code, and one place that connects all parts (`hub.ts`). `relay` and `shared` have no folders that import each other. The Hub has these problems:

| Problem | Shown by |
|---|---|
| Folders import each other | 18 pairs of folders, 7 of them also at runtime. No single files form a cycle at runtime |
| `http/` has two jobs | It contains the HTTP tools that every feature uses, and `owner-routes.ts` and `public-server.ts`, which import the features |
| `access/` has several topics | 32 files for users, credentials, MCPs, access groups, auto-approval and `/me` |
| Queries outside of repositories, against BE-14 | `access/mcp-access.ts` mixes SQL with the rules for access |
| Repositories have no fixed place | The Relay repositories are in `db/`, the others are in the folder of their feature |

## Decision

### ENG-18. The Hub is organized in feature modules

**Status:** Accepted

**Decision:** The Hub is one program that is divided into feature modules. This is known as a modular monolith. Each feature has its own folder in `packages/hub/src/modules/`, with all its layers inside. The layers of BE-29 stay: routes call services, and services call repositories.

```text
packages/
  hub/src/
    main.ts, hub.ts      start of the program, and the place that connects all parts
    server/              public and local server, registers all routes
    http/                HTTP tools for all features, imports no feature
    db/                  connection, tables, migrations, database backups
    modules/             one folder for each feature
    integrations/        clients for WorkOS, Cloudflare and Loki
    audit/ identity/ settings/   base parts that several features use
    cli/ setup/ testing/
  relay/  shared/  dummy-mcp/    the structure stays
```

**Rules:**
- All packages stay in `packages/` (ENG-06). The console gets its own package there when its work starts.
- `access/` is split into one module for each topic.
- `http/` contains only tools for all features. The registration of routes is in `server/`.
- A repository is in the module of its feature, not in `db/`.
- File names stay as they are, for example `user-routes.ts`, `user-service.ts` and `user-repository.ts`. Tests stay next to the code.
- A domain of ENG-14 is a module in `modules/`, a client in `integrations/`, or another folder directly in `src/`. Each has its own errors and constants file when it needs one.

A module looks like this:

```text
modules/users/
  user-routes.ts         HTTP only: checks the input and calls the service
  user-service.ts        rules, no SQL
  user-repository.ts     SQL only
  users-errors.ts        errors of this module (ENG-14)
  users-constants.ts     log events, limits and paths of this module (ENG-14)
  user.test.ts
```

**Why:** Folders for each feature with layers inside are a common structure for Node.js services. A contributor finds everything about users in one folder. The step from today is small, because most file names and layers already follow this pattern.

**Alternatives rejected:**
- Global folders `routes/`, `services/` and `repositories/`: familiar, but one feature is spread over many folders.
- NestJS: very familiar, but it replaces the framework (BE-29) and the simple start code.
- Clean or Hexagonal Architecture: more layers than this project needs (ENG-01).
- Only move the registration of routes and keep the other folders: cheaper, but `access/` stays hard to understand.
- `apps/` for programs and `packages/` for libraries: common, but the owner prefers to keep one folder.

**Risks:**
- **Medium:** many files move, so open branches get conflicts, and `git blame` needs `--follow` or `-C`. The work is done in small commits, and moves are separate from changes where possible.
- **Medium:** users, credentials and access groups change together in one database transaction. The split must not divide a transaction.
- **Low:** new folders alone do not stop new cycles. This needs the check in detail 2 below.

## Details

| # | Detail | Status |
|---|---|---|
| 1 | Which folder may import which, see "Import directions" | Accepted 2026-12-27 |
| 2 | `npm run check` fails when an import goes in a wrong direction. The rules of Biome are tried first (ENG-10). A new tool is added only if they are not enough and the owner agrees | Accepted 2026-12-27 |
| 3 | The modules and their content, see "Modules" | Accepted 2026-12-27 |
| 4 | Response shapes that another module or the CLI uses are in `<name>-schemas.ts`, not in a route file. Today the CLI and `me-routes.ts` import them from route files | Accepted 2026-12-27 |

### Import directions

| Folder | May import |
|---|---|
| `hub.ts`, `main.ts` | Everything |
| `server/` | Modules, `integrations/` and the base parts |
| `cli/`, `setup/` | Modules, `integrations/` and the base parts. `cli/` also uses `setup/` |
| `modules/` | Other modules without a cycle, `integrations/` and the base parts |
| `integrations/` | The base parts, never a module |
| Base parts: `http/`, `db/`, `audit/`, `identity/`, `settings/` | Only other base parts, without a cycle |

- Imports of types count too, because they also decide what can move or change alone.
- `paths.ts` and `hub-constants.ts` import no other folder, so every folder may use them.

### Modules

| Module | Content | Uses these modules |
|---|---|---|
| `access-grants` | Which MCPs and tools somebody can use: rules, SQL and schemas from `mcp-access.ts` and `access-schemas.ts`. Rules and SQL become separate files | none |
| `users` | Listed users and their invitations | `access-grants` |
| `access-groups` | Access groups | `access-grants` |
| `credentials` | API keys and clients | `access-grants`, `users` |
| `login` | Login and session of the console | `users` |
| `external-resources` | Public addresses and what the Hub creates for them. Also `mcp-address.ts` | `login` |
| `relays` | Relays, their connections, and both repositories from `db/` | `external-resources` |
| `mcps` | MCPs and their tools | `access-grants`, `external-resources`, `relays` |
| `auto-approval` | Auto-approval of new clients | `access-grants`, `credentials`, `mcps`, `users` |
| `me` | The own data of the person who is logged in | `credentials`, `login`, `mcps`, `users` |
| `activity` | List of tool calls | none |
| `integration-settings` | Routes and service for the settings of the integrations | `external-resources` |
| `mcp-endpoint` | The MCP endpoint, with the check of access (`mcp-authorizer.ts`) and the OAuth metadata | All except `access-groups`, `integration-settings`, `login` and `me` |

**Checked:** a script applied this table to the real imports of the Hub, without tests. No folders import each other, also not with types only. This needs the small moves in phases S1 to S4 of the [plan](../implementations/2026-12-27-0900-project-structure-plan.md). The script worked with file and export names, so the compiler and the tests must confirm the result. It did not place the log events of `access-constants.ts`.

## Sources

Read as search summaries, not as complete pages:

- [Node.js Best Practices](https://github.com/goldbergyoni/nodebestpractices): structure by business components, with layers inside
- [Turborepo: structuring a repository](https://turborepo.dev/docs/crafting-your-repository/structuring-a-repository): `apps/` and `packages/`
- [Biome: noRestrictedImports](https://biomejs.dev/linter/rules/no-restricted-imports/) and [noImportCycles](https://biomejs.dev/linter/rules/no-import-cycles/)
