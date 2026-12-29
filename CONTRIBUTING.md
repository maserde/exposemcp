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
node --test packages/hub/src/modules/mcp-tool-groups/mcp-tool-groups.test.ts
```

Run the database tests with PostgreSQL enabled:

```sh
TEST_POSTGRES_URL=postgres://postgres:test@127.0.0.1:5432/postgres node --test packages/hub/src/db/database.test.ts
```

Use a local database that contains only test data. Its user must be able to create schemas. Without `TEST_POSTGRES_URL`, the PostgreSQL tests are skipped. The variable also works with `npm test`.

The Keycloak tests create and remove realms. Use only a disposable server. Without `TEST_KEYCLOAK_URL`, these tests skip. For a local test, start Keycloak in a separate terminal:

```sh
docker run --rm -p 127.0.0.1:8080:8080 \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
  -e KC_BOOTSTRAP_ADMIN_PASSWORD=test-only \
  quay.io/keycloak/keycloak:26.8.4 start-dev
```

Wait for startup. Use the server base URL, not a realm URL. The test administrator and password below are the fixture defaults, not Hub credentials.

```sh
TEST_KEYCLOAK_URL=http://127.0.0.1:8080 \
  TEST_KEYCLOAK_ADMIN=admin \
  TEST_KEYCLOAK_PASSWORD=test-only \
  node --test packages/hub/src/integrations/oidc/keycloak.test.ts
```

Stop the temporary container with Ctrl+C after the test.

To build the Relay package or the Hub container image, run the relevant command below. The Hub image build requires Docker with Compose. See the [README](README.md#development) for development and deployment setup.

```sh
npm run build -w @exposemcp/relay
docker compose build
```

## Short commands with make

The [Makefile](Makefile) has short commands for the steps above and for development. `make` shows them all. It needs Bash, and the targets with a container need Docker.

| Command | What it does |
| --- | --- |
| `make verify` | Runs the checks, all tests with a temporary PostgreSQL, and the Relay build. |
| `make test-linux` | Runs all tests in a Linux container, one file at a time. Some problems appear only there. It takes about four minutes and needs 1 GB of free memory in Docker. |
| `make dev-hub`, `make dev-relay`, `make dev-mcp` | Run a Hub, a Relay or the dummy MCP from the source. |
| `make hub ARGS="..."`, `make relay ARGS="..."` | Run a command of the development Hub or Relay. |

The development Hub and Relay keep their data in `data/`, which Git ignores. They do not change a Hub or Relay that is installed on the same machine.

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
- `integrations/`: Contains the login providers, Cloudflare and Loki clients.
- `http/`: Provides shared HTTP tools and imports no feature.
- `db/`: Manages database connections, tables, migrations, and database backups.
- `audit/`: Provides shared audit recording.
- `identity/`: Manages the Hub identity.
- `settings/`: Provides shared Hub settings.
- `testing/`: Holds shared fixtures and test helpers.

## Standards

[ENGINEERING.md](ENGINEERING.md) has all engineering standards. Read it before you write code. For a first change, [Structure and imports](ENGINEERING.md#structure-and-imports) is the most important part: it shows how to write an import, and which folder may import which. `npm run check` refuses a wrong import.

## Add a Hub feature

Create one folder under `packages/hub/src/modules/`. Use `modules/mcp-tool-groups/` as a working example:

| File | What it does |
| --- | --- |
| `mcp-tool-group-routes.ts` | Validates HTTP requests and calls the service. |
| `mcp-tool-group-schemas.ts` | Defines the response schema and type shared with the CLI. |
| `mcp-tool-group-service.ts` | Implements the rules for creating, updating, and removing groups. |
| `mcp-tool-group-repository.ts` | Reads and writes groups and saves grants in the same transaction. |
| `mcp-tool-groups-errors.ts` | Defines feature errors, such as a duplicate group name. |
| `mcp-tool-groups-constants.ts` | Defines the route path and log events. |
| `mcp-tool-groups.test.ts` | Tests group routes, permissions, and grant changes. |

1. Define the feature's request and response shapes. Put shapes shared outside the routes in a `*-schemas.ts` file.
2. Put the feature rules in the service and the database queries in the repository. Keep related writes in the same transaction, as the MCP tool group repository does.
3. Add HTTP routes when needed. Have them call the service. Keep feature errors and constants in the feature folder.
4. Connect the feature in [`hub.ts`](packages/hub/src/hub.ts). It creates `McpToolGroupService` with the database and logger. For management routes, name the action of each route (BE-88) and register the feature in [`server/owner-routes.ts`](packages/hub/src/server/owner-routes.ts). It calls `registerMcpToolGroupRoutes` with that service.
5. A new module may import base folders and integrations, but no other module. If it needs one, add its rule to [`biome-import-rules.json`](biome-import-rules.json), and check that it makes no cycle, also not through a third module. For example, `relays` uses `external-resources`, which uses `login`, so `login` may not use `relays`.
6. Add tests next to the code. Cover success and failure.

## Before you commit

```sh
npm run format
npm run check
npm test
```

If you change database code, also run the suite with `TEST_POSTGRES_URL` set. Review the engineering standards and the relevant decisions before you commit.

- [Engineering standards](ENGINEERING.md)
- [All decisions](docs/requirements/)

Push your branch and open a pull request. `main` accepts no direct pushes, and all checks must pass before the merge ([INF-11](docs/requirements/2026-12-28-1444-infrastructure-branch-rules.md)).
