# Development setup

You need Node.js 24 or later to work on ExposeMCP. Docker is needed only for the image and for the tests on PostgreSQL and Linux.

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

A login and public addresses need real WorkOS and Cloudflare accounts. The tests use replacements for both.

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

`make` alone shows all commands. Without `make`, use `npm run format`, `npm run check` and `npm test`.

## Tests

The tests use the test runner of Node.js and are next to the code, as `*.test.ts`. Database code runs on SQLite and PostgreSQL. Without `TEST_POSTGRES_URL`, the PostgreSQL tests are skipped.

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
