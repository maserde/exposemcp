# Development setup

You need Node.js 24 or later to work on ExposeMCP. Use Docker for the image, Linux tests and temporary PostgreSQL or Keycloak services.

## Set up the repository

```bash
git clone https://github.com/maserde/exposemcp.git
cd exposemcp
npm ci --ignore-scripts
```

## Run from the source

```bash
make dev-hub
make hub ARGS="relays create home"
make relay ARGS="pair http://localhost:8080"
make dev-relay
```

`make dev-hub` and `make dev-relay` keep running, so use a separate terminal for each. The data is in `data/`, which Git ignores. These commands never touch a real Hub or Relay on the same machine.

For a real login and real AI apps, use `make setup` and then `make dev` instead. They also start Keycloak, the Cloudflare tunnels and PostgreSQL for the database tests, in Docker. You need a domain at Cloudflare. [CONTRIBUTING.md](../../CONTRIBUTING.md#test-with-real-apps-and-login-providers) explains the settings and the tests. The usual tests use local replacements.

## Commands

| Command | What it does |
| --- | --- |
| `make format` | Formats the code |
| `make check` | Checks types, formatting, lint rules and import directions |
| `make test` | Runs all tests |
| `make test FILE=<path>` | Runs one test file |
| `make test-postgres` | Runs all tests, also those on a temporary PostgreSQL |
| `make test-linux` | Runs all tests in a Linux container |
| `make verify` | Runs everything that must pass before a commit |
| `make build-relay` | Builds the Relay into one file |
| `make build-image` | Builds the image as `exposemcp-hub:dev` |
| `make dev-mcp` | Runs the MCP server for tests |
| `make setup` | Prepares login, public addresses and test MCPs |
| `make dev` | Runs everything that `make setup` prepared |
| `make provider PROVIDER=<name>` | Changes the login provider to `keycloak` or `workos` |
| `make clean` | Deletes everything that `make setup` created |

`make` alone shows all commands. Without `make`, use `npm run format`, `npm run check` and `npm test`.

## Tests

The tests use the test runner of Node.js and are next to the code, as `*.test.ts`. Database code runs on SQLite and PostgreSQL. Without `TEST_POSTGRES_URL`, the PostgreSQL tests are skipped.

### Test with Keycloak

1. Use a disposable Keycloak only. The tests create and remove realms. Keep port 8080 free. Start the server in a separate terminal:

   ```bash
   docker run --rm -p 127.0.0.1:8080:8080 \
     -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
     -e KC_BOOTSTRAP_ADMIN_PASSWORD=test-only \
     quay.io/keycloak/keycloak:26.8.4 start-dev
   ```

2. Wait for startup. Run the test from the repository root. Without `TEST_KEYCLOAK_URL` it skips. `TEST_KEYCLOAK_ADMIN` and `TEST_KEYCLOAK_PASSWORD` are for the test fixture only.

   ```bash
   TEST_KEYCLOAK_URL=http://127.0.0.1:8080 \
     TEST_KEYCLOAK_ADMIN=admin \
     TEST_KEYCLOAK_PASSWORD=test-only \
     node --test packages/hub/src/integrations/oidc/keycloak.test.ts
   ```

3. Press Ctrl+C in the server terminal to stop and remove the container.

## Rules for the code

The repository has these documents for contributors:

| Document | Content |
| --- | --- |
| `CONTRIBUTING.md` | Map of the repository, and the steps to add a feature to the Hub |
| `ENGINEERING.md` | The engineering standards. They are mandatory for every change |
| `docs/requirements/` | The decisions, with their reasons and rejected alternatives |
| `docs/concepts/` | Explanations of single topics |

The most important standards:

- Look for an existing library before you write new code, and never write your own security code.
- Routes call services, and services call repositories. Only repositories contain SQL.
- Error codes, messages and log events are in one file for each domain.
- A feature is finished only when its start, result and failures are logged.
- Every bug fix has a test that fails without the fix.

Everything in the repository is public. Never commit secrets, real hostnames or personal data.
