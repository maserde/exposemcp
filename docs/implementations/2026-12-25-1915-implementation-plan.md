# Implementation plan: MVP backend and infrastructure

- **Date:** 2026-12-25 19:15 WIB
- **Status:** Accepted (2026-12-25)
- **Scope:** Hub, Relay, Launcher, network guard and host runner. The dashboard is planned separately
- **Based on:** decisions BE-01 to BE-41, ENG-01 to ENG-08 and INF-01 to INF-04 in [../requirements/](../requirements/)

This plan says in which order we build. The decisions say what we build. If they differ, the decision is right.

## Rules for every phase

- Each phase ends with something that works and can be tested.
- Every flow logs its start, result and failures with the `requestId` (BE-34, ENG-05).
- Every flow has an automatic test for success and for at least one failure.
- At the end, compare the result with the decisions and mark changes as superseded (see `AGENTS.md`).
- Run `npm run format` and `npm run check` before every commit ([ENG-10](../requirements/2026-12-25-1956-engineering-formatter-and-linter.md)).
- Before the next phase starts, inspect the code with WebStorm and clean it up ([ENG-09](../requirements/2026-12-25-1953-engineering-code-inspection.md)).
- No real MCP is exposed before phase 2 is finished.

## Phase 1: first working call

**Status:** Finished (2026-12-25). See [the result](2026-12-25-1942-phase-1-result.md).

**Result:** an MCP client calls a dummy MCP through a temporary Cloudflare address, the Hub and the Relay.

| # | Task | Decisions |
|---|---|---|
| 1.1 | Project structure, TypeScript, tests and local image builds | ENG-01, INF-02 |
| 1.2 | Three Compose files. Parts that are not set up wait and do not restart again and again | INF-01 |
| 1.3 | Hub: Fastify, SQLite through Kysely, migrations | BE-14, BE-29, BE-31 |
| 1.4 | Shared connection code: WebSocket, heartbeat, reconnect, cancel, lost calls | BE-25 |
| 1.5 | Pair the Hub and Relay with key pairs, and regenerate keys | BE-26, BE-27 |
| 1.6 | Relay reads `mcp.json` and connects to an MCP by `url`, with Streamable HTTP or the older SSE | BE-04, BE-07, BE-28, BE-35 |
| 1.7 | Public MCP endpoint for old and new clients, with keep-alive data and cancel | BE-28, BE-38, BE-41 |
| 1.8 | Logs with `requestId` to daily files, and `hub logs --request` | BE-23, BE-34 |

**Limits:** only a dummy MCP, a temporary test key and a temporary address.

**Done when:**
- `docker compose up -d` starts everything on a clean machine.
- List, call, progress, error and cancel work with an old and a new SDK client.
- A silent call of more than 125 seconds finishes.
- A stopped Relay gives a clear `relay_offline` error, and works again after it returns.
- One `requestId` shows the whole path in the logs. Since BE-45, this needs one search in the Hub and one in the Relay.

## Phase 2: login and access

**Status:** Finished (2026-12-25). Claude and ClickUp Brain were not tested, which the owner accepted. See [the result](2026-12-25-2020-phase-2-result.md).

**Result:** only approved clients can use an MCP, and only the tools they are allowed to use.

| # | Task | Decisions |
|---|---|---|
| 2.1 | Integration settings with encrypted secrets | BE-11, ENG-03 |
| 2.2 | First setup, and owner login with Google through WorkOS | BE-10, BE-12, BE-16 |
| 2.3 | OAuth for MCP clients, and approval of new client apps | BE-09 |
| 2.4 | API keys: hashed, shown once, expiry and revoke | BE-09 |
| 2.5 | Access per credential, MCP and tool. New tools are blocked by default | BE-19, BE-21 |
| 2.6 | Audit log, Loki, and optional logged inputs | BE-22, BE-23, BE-24, BE-34 |
| 2.7 | REST API and CLI for all of the above | BE-16, BE-30, ENG-04 |

**Tests with the owner:** hostname wildcards in WorkOS, and Gemini with two dummy MCPs at the same time. Both need real accounts and a temporary hostname.

**Done when:**
- A token for one MCP is refused by another MCP.
- A blocked tool is not listed, and a direct call to it is refused in the Hub.
- Claude, Gemini and ClickUp Brain can log in and call a tool.

**Stop point:** if Gemini or the wildcard test fails, review BE-39 before phase 3.

## Phase 3: Cloudflare and WorkOS management

**Status:** Finished (2026-12-25). See [the result](2026-12-25-2159-phase-3-result.md).

**Result:** exposing an MCP is one action in the Hub.

| # | Task | Decisions |
|---|---|---|
| 3.1 | Create and check the platform's own tunnel | BE-15, BE-18 |
| 3.2 | Create the hostname, DNS record and WorkOS entry for an MCP, and remove them again | BE-18, BE-39 |
| 3.3 | Safe retry after a failed step, and show differences with the real state | BE-18 |

**Done when:**
- An MCP is exposed and removed again without opening another dashboard.
- A failure in the middle can be retried without duplicates.
- A test proves that the Hub never changes a tunnel or DNS record that it did not create.

## Phase 4: container MCPs

> **Superseded by BE-53 (2026-12-26):** The result of this phase was removed, because the Relay runs MCPs directly. See [2026-12-26-0106-backend-relay-on-host.md](../requirements/2026-12-26-0106-backend-relay-on-host.md).

**Status:** Finished (2026-12-25). See [the result](2026-12-25-2243-phase-4-result.md).

**Result:** Grafana and Hoppscotch run in isolated containers.

| # | Task | Decisions |
|---|---|---|
| 4.1 | Launcher with a fixed list of allowed settings | BE-32 |
| 4.2 | Network guard, and approved exceptions through the Relay CLI | BE-40 |
| 4.3 | `npx` and `uvx` with a separate cache for each MCP | BE-36 |
| 4.4 | `image` entries, and a helpful error for `docker` entries | BE-35 |
| 4.5 | Start, stop, restart and reuse of MCP processes over stdio | BE-07, BE-28, BE-32 |

**Done when:**
- The network test of BE-40 passes as an automatic test.
- Unsafe Launcher requests, such as host folders or privileged mode, are refused.
- A pinned version starts from the cache without internet.
- Grafana works with one approved exception.

## Phase 5: host MCPs

> **Superseded by BE-53 (2026-12-26):** The result of this phase was removed, because the Relay runs MCPs directly. See [2026-12-26-0106-backend-relay-on-host.md](../requirements/2026-12-26-0106-backend-relay-on-host.md).

**Status:** Finished (2026-12-26). See [the result](2026-12-26-0043-phase-5-result.md).

**Result:** JetBrains IDEs and `desktop-commander` work through the platform.

| # | Task | Decisions |
|---|---|---|
| 5.1 | JetBrains IDEs as approved host endpoints | BE-05, BE-17, BE-28 |
| 5.2 | Host runner: install, pair, approve and start with the machine | BE-06, BE-33, BE-37 |
| 5.3 | Separate OS user, `--allow` and `--as-user` | BE-20 |

**Tests with the owner:** try to bypass the approval on macOS, and use protected folders. Both need the admin password and a temporary OS user. Run these tests before building all of 5.2.

**Done when:**
- A changed configuration needs a new approval.
- An MCP cannot approve itself or change the runner's files.

**Stop point:** if the approval can be bypassed, do not expose a terminal MCP. Review BE-17 and BE-20 first.

## Phase 6: release and move

**Result:** the owner uses the new platform every day.

| # | Task | Decisions |
|---|---|---|
| 6.1 | Backups, export, restore, and a backup before updates | INF-03 |
| 6.2 | Publish the images and the npm package | INF-02, BE-33 |
| 6.3 | Move MCPs and clients one at a time | INF-04 |

> **Superseded by INF-05 and BE-54 (2026-12-26):** 6.2 publishes one image, `hub`, and the npm package of the Relay.

> **Update (2026-12-26):** 6.1 is finished, see [2026-12-26-0510-phase-6-1-result.md](2026-12-26-0510-phase-6-1-result.md). The project is public with the MIT license (INF-06). 6.2 is finished, see [2026-12-26-0610-phase-6-2-preparation.md](2026-12-26-0610-phase-6-2-preparation.md). 6.3 is finished, see [2026-12-26-0510-phase-6-3-result.md](2026-12-26-0510-phase-6-3-result.md).

**Needs the owner's decision:** public or private source repository, the npm package name, and the first publication.

**Done when:**
- A restore from an export works on a clean machine.
- A Relay that is one minor version behind still works.
- The old setup has been unused for one week.

## Also to test

| Test | Phase |
|---|---|
| The Mac sleeps and wakes up, and a connection stays open for days | 2, with the first stable hostname |
| **Closed in phase 2.** How old a log line can be before Loki rejects it: 7 days, and about 1 hour behind the newest line of its stream | 2 |
| Linux: guard, host runner, and containers that need the host's `127.0.0.1` | 5 |

> **Superseded by BE-53 (2026-12-26):** On Linux, test `relay start` with a real `systemd`. Passed in an Ubuntu container (BE-55).

## Confirmed with this plan

Recorded as ENG-06 and ENG-07 in [2026-12-25-1917-engineering-repository.md](../requirements/2026-12-25-1917-engineering-repository.md).

| # | Choice | Reason |
|---|---|---|
| 1 | One repository with npm workspaces, in `app/`: `packages/` for `hub`, `relay`, `launcher`, `host-runner` and `shared` | The parts share the connection code and types, and npm is already used |
| 2 | The test runner built into Node.js (`node:test`) | No extra dependency (ENG-02) |

> **Superseded by BE-53 (2026-12-26):** The packages in row 1 are now `hub`, `relay`, `shared` and `dummy-mcp`.
