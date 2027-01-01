# Contributing to ExposeMCP

ExposeMCP has two services. The Hub manages access. It also has the login and the API for the console, the web interface. The console can sign in and out. Its other pages are a prototype with sample data and do not use the API yet. The Relay connects the Hub to private MCP servers.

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

Use a local database that contains only test data. Its user must be able to create databases, because each test file uses its own. Without `TEST_POSTGRES_URL`, the PostgreSQL tests are skipped. The variable also works with `npm test`.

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

## Test with real apps and login providers

The automatic tests use simulated apps. Before a release that changes login or OAuth, also test with a real AI app. `make setup` prepares a Hub, a Relay and two test MCPs with public addresses under your own domain. The Hub and the Relay run from the source. Only third-party services run in Docker: Keycloak, the Cloudflare tunnels and PostgreSQL for the database tests. A Hub or Relay that is installed on the same machine does not change ([INF-12](docs/requirements/2026-12-30-0240-infrastructure-development-setup.md)).

You need Docker with about 1.5 GB of free memory, a domain at Cloudflare, and the free ports 8080 and 9101. Fill in the domain, the owner's email and the Cloudflare token first. `.env.example` explains each setting:

```sh
cp .env.example .env && chmod 600 .env
```

`make setup` saves random passwords for Keycloak, PostgreSQL and the test users in `.env`. To change one later, run `make clean` first.

For WorkOS, do these steps by hand once, because WorkOS has no API for them:

1. Create a test environment, and copy its client ID, AuthKit URL and API key to `.env`.
2. Turn on sign-in with email and password. The test users have a password.

| Command | What it does |
| --- | --- |
| `make setup` | Creates the login provider, the tunnels, the DNS records and two test MCPs. Add `PROVIDER=workos` to start with WorkOS instead of Keycloak. It needs empty `data/hub` and `data/relay` folders. |
| `make dev` | Runs everything until Ctrl+C. It shows the addresses, the users and where their passwords are. Start it again after a code change. |
| `make hub ARGS="..."` | Runs a command of the development Hub, for example `clients list`. |
| `make provider PROVIDER=workos` | Changes the login provider, or back with `PROVIDER=keycloak`. Stop `make dev` first. This ends all logins and client apps of the development Hub. |
| `make clean` | Deletes the tunnels, DNS records, WorkOS test users and containers that these commands created, and all data of the development Hub and Relay. `.env` stays. |

Run `make dev` in one terminal and `make hub` in a second one. Then test:

1. Log in at the Hub address as the owner.
2. Connect an AI app to the first MCP address. The consent page must show the owner's email, the redirect address and the tools. Click **Allow**. The app must work at once. Call the tool `echo`.
3. Wait more than 10 minutes and call the tool again. The Hub now renews the login at the provider.
4. Disable the owner on the Keycloak admin page, or delete the user in the WorkOS test environment. After 10 minutes at most, the app must lose access.
5. Connect as `person@example.com`. The Hub must refuse the login, show this email and say that the owner must add it to the users list. `make hub ARGS="clients list"` must show no new client.
6. Stop `make dev`, change the login provider and start it again. The client apps are deleted. Connect the app again and click **Allow**.

These tests do not use the Hub image. Test the image separately before a release.

## Repository map

`packages/` contains the npm workspaces:

- `hub/`: Public service, console login and API, authentication, and access control.
- `relay/`: Private service that runs next to the MCP servers.
- `console/`: Web interface of the Hub, and a prototype of its pages. See its [README](packages/console/README.md).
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
