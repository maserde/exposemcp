# Result: help and output of both CLIs

- **Date:** 2026-12-29 14:31 WIB
- **Status:** Finished. Released with version 0.6.0
- **Plan:** [2026-12-29-1340-cli-help-and-output-plan.md](2026-12-29-1340-cli-help-and-output-plan.md) (BE-91, BE-92, and BE-72 for the Relay)

Each group and command of `hub` and `relay` has its own help. A typing mistake gives a suggestion, and unused input is refused in both CLIs. Lists of the Hub are tables or blocks in a terminal, and stay tab-separated in pipes.

## Differences from the plan

- The Hub has 61 commands in the help instead of 59, because `integrations set` is split into `workos`, `cloudflare` and `loki`. They are typed as before.
- The Relay commands have no list of definitions like the Hub. Ten commands do not need it (ENG-01).

## Behavior to know

- `relay logs` prints readable lines. A script must use `relay logs --request <id> --json`, which prints one JSON array.
- The text of input errors changed. An unknown command prints one line to stderr, and no longer the whole help to stdout.
- A value cannot start with a dash, also not as `--name=-x`. Only `--arg` accepts it.
- Some cells repeat their header in a terminal, for example `management: off` under `MANAGEMENT LEVEL`. The cells are the same as in pipes, which must not change (BE-92).

## Checks

- 433 tests passed and 0 failed. One test is skipped, because it needs PostgreSQL. `npm run check` passed.
- WebStorm (ENG-09): no finding in the changed production code. Kept in tests: older warnings about SQL without a data source, an `http` address, a regular expression and deprecated MCP SDK names.
- The Docker image was built. In a container terminal, `hub roles actions` was a table at 160 columns and blocks at 60. The width was right in 10 of 10 runs.
- The built npm file of the Relay shows its help, refuses wrong input, and its license file contains Commander.
- The published Relay was started with `relay start` as a real login service on macOS. `relay status` showed it running, and it connected to its Hub.

## Not verified

- `relay stop` with a real login service, and the login service on Linux.
- Tables and blocks in a terminal with the data of a real Hub.
