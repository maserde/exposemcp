# Implementation plan: MVP backend and infrastructure

- **Date:** 2026-12-25 19:15 WIB
- **Status:** Accepted (2026-12-25). All phases are finished
- **Scope:** Hub, Relay, Launcher, network guard and host runner (the last three were removed, BE-53). The dashboard has its own [plan](2026-12-26-1209-dashboard-backend-plan.md)
- Related: BE-01 to BE-41, ENG-01 to ENG-08, INF-01 to INF-04

## Rules for every phase

- Each phase ends with something that works and can be tested.
- Every flow logs its start, result and failures with the `requestId` (BE-34, ENG-05), and has an automatic test for success and for at least one failure.
- At the end, compare the result with the decisions (see `AGENTS.md`).
- Run `npm run format` and `npm run check` before every commit (ENG-10).
- Before the next phase, inspect the code with WebStorm and clean it up (ENG-09).
- No real MCP is exposed before phase 2 is finished.

## Phases

| Phase | Content | Outcome |
|---|---|---|
| 1 | First working call: project structure, Compose, Hub, connection, pairing, `mcp.json`, MCP endpoint, logs (1.1 to 1.8) | Finished 2026-12-25, [result](2026-12-25-1942-phase-1-result.md) |
| 2 | Login and access: integration settings, owner login, OAuth and API keys, tool access, audit and Loki, API and CLI (2.1 to 2.7) | Finished 2026-12-25, [result](2026-12-25-2020-phase-2-result.md). Claude and ClickUp Brain were not tested, which the owner accepted |
| 3 | Cloudflare and WorkOS management: tunnel, hostname, DNS, WorkOS entry, safe retry (3.1 to 3.3) | Finished 2026-12-25, [result](2026-12-25-2159-phase-3-result.md) |
| 4 | Container MCPs: Launcher, network guard, package caches (4.1 to 4.5) | Finished 2026-12-25, [result](2026-12-25-2243-phase-4-result.md). Removed by BE-53 |
| 5 | Host MCPs: IDE endpoints, host runner, separate OS user (5.1 to 5.3) | Finished 2026-12-26, [result](2026-12-26-0043-phase-5-result.md). Removed by BE-53 |
| 6.1 | Backups, export, restore, backup before updates (INF-03) | Finished, [result](2026-12-26-0510-phase-6-1-result.md) |
| 6.2 | Publish the `hub` image and the Relay npm package (INF-05, BE-54) | Finished, [result](2026-12-26-0610-phase-6-2-preparation.md) |
| 6.3 | Move MCPs and clients one at a time (INF-04) | Finished, [result](2026-12-26-0510-phase-6-3-result.md) |

## Open checks

- The Mac sleeps and wakes up, and a connection stays open for days.
- A Relay that is one minor version behind the Hub still works.

Closed: Loki rejects lines older than 7 days, or about 1 hour behind the newest line of the same stream (phase 2). `relay start` with a real `systemd` passed in an Ubuntu container (BE-55).

## Confirmed with this plan

Recorded as ENG-06 and ENG-07: one repository with npm workspaces (`hub`, `relay`, `shared`, `dummy-mcp`), and the test runner of Node.js (`node:test`).
