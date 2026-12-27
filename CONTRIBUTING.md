# Contributing to ExposeMCP

ExposeMCP has two services. The Hub manages access. It also has the login and the API for the console, the web interface, which is not in this repository yet. The Relay connects the Hub to private MCP servers.

## Set up and test

Use Node.js 24 or later and npm. Run the commands from the repository root. Node runs the TypeScript tests directly; no build is needed.

Install dependencies:

```sh
npm ci --ignore-scripts
```

Run all tests:

```sh
npm test
```

Run one test file with the same Node test runner:

```sh
node --test packages/hub/src/modules/access-groups/access-groups.test.ts
```

Run the database tests with PostgreSQL enabled:

```sh
TEST_POSTGRES_URL=postgres://postgres:test@127.0.0.1:5432/postgres node --test packages/hub/src/db/database.test.ts
```

Use a local database that contains only test data. Its user must be able to create schemas. Without `TEST_POSTGRES_URL`, the PostgreSQL tests are skipped. The variable also works with `npm test`.

To build the Relay package or the Hub container image, run the relevant command below. The Hub image build requires Docker with Compose. See the [README](README.md#development) for development and deployment setup.

```sh
npm run build -w @exposemcp/relay
docker compose build
```

## Repository map

`packages/` contains the npm workspaces:

- `hub/`: Public service, console, authentication, and access control.
- `relay/`: Private service that runs next to the MCP servers.
- `shared/`: Code used by the Hub and Relay.
- `dummy-mcp/`: MCP server used only in tests.

In `packages/hub/src/`, `main.ts` starts the program and `hub.ts` connects all parts. The folders are:

- `server/`: Starts the public and local servers and registers their routes.
- `cli/`: Defines Hub commands and their options.
- `setup/`: Handles Hub setup and related setup commands.
- `modules/`: Contains one folder per Hub feature.
- `integrations/`: Contains clients for WorkOS, Cloudflare, and Loki.
- `http/`: Provides shared HTTP tools and imports no feature.
- `db/`: Manages database connections, tables, migrations, and database backups.
- `audit/`: Provides shared audit recording.
- `identity/`: Manages the Hub identity.
- `settings/`: Provides shared Hub settings.
- `testing/`: Holds shared fixtures and test helpers.

## Imports

Import another folder with the name of the package, which stands for its `src` folder. Use `./` only for a file in the same folder. Do not write `../http/problem.ts` or `./http/problem.ts`.

```ts
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { accessGroupErrors } from './access-groups-errors.ts';
```

The Hub and the Relay share code only through `@exposemcp/shared`. Tests may import both.

## Import directions

| From | May import |
| --- | --- |
| `hub.ts`, `main.ts` | Everything. |
| `server/` | Modules, integrations, and base folders. |
| `cli/`, `setup/` | Modules, integrations, and base folders. The CLI may also import setup. |
| `modules/` | Other modules without a cycle, integrations, and base folders. |
| `integrations/` | Base folders only. No modules. |
| Base folders: `http/`, `db/`, `audit/`, `identity/`, `settings/` | Other base folders without a cycle. |

Type imports count. Any folder may use `paths.ts` and `hub-constants.ts`. The rules do not apply to tests. `npm run check` refuses an import in a wrong direction. The rules are in [`biome-import-rules.json`](biome-import-rules.json).

## Add a Hub feature

Create one folder under `packages/hub/src/modules/`. Use `modules/access-groups/` as a working example:

| File | What it does |
| --- | --- |
| `access-group-routes.ts` | Validates HTTP requests and calls the service. |
| `access-group-schemas.ts` | Defines the response schema and type shared with the CLI. |
| `access-group-service.ts` | Implements the rules for creating, updating, and removing groups. |
| `access-group-repository.ts` | Reads and writes groups and saves grants in the same transaction. |
| `access-groups-errors.ts` | Defines feature errors, such as a duplicate group name. |
| `access-groups-constants.ts` | Defines the route path and log events. |
| `access-groups.test.ts` | Tests group routes, permissions, and grant changes. |

1. Define the feature's request and response shapes. Put shapes shared outside the routes in a `*-schemas.ts` file.
2. Put the feature rules in the service and the database queries in the repository. Keep related writes in the same transaction, as the access group repository does.
3. Add HTTP routes when needed. Have them call the service. Keep feature errors and constants in the feature folder.
4. Connect the feature in [`hub.ts`](packages/hub/src/hub.ts). It creates `AccessGroupService` with the database and logger. For owner routes, register the feature in [`server/owner-routes.ts`](packages/hub/src/server/owner-routes.ts). It calls `registerAccessGroupRoutes` with that service.
5. A new module may import base folders and integrations, but no other module. If it needs one, add its rule to [`biome-import-rules.json`](biome-import-rules.json), and check that it makes no cycle, also not through a third module. For example, `relays` uses `external-resources`, which uses `login`, so `login` may not use `relays`.
6. Add tests next to the code. Cover success and failure.

## Before you commit

```sh
npm run format
npm run check
npm test
```

If you change database code, also run the suite with `TEST_POSTGRES_URL` set. Review the engineering standards and the relevant decisions before you commit.

- [Engineering standards](AGENTS.md)
- [Project structure decision](docs/requirements/2026-12-27-0900-engineering-project-structure.md)
- [Import alias decision](docs/requirements/2026-12-27-0943-engineering-import-alias.md)
- [All decisions](docs/requirements/)
