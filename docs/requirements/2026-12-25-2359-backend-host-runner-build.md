# Backend: build step of the host runner

- **Date:** 2026-12-25 23:59 WIB
- **Scope:** How the host runner is packed for npm and for the protected copy, MVP
- **Supersedes:** part of BE-33 in [2026-12-25-1845-backend-host-runner-install.md](2026-12-25-1845-backend-host-runner-install.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-50)

## Context

All packages run their TypeScript directly with Node.js. This does not work for the host runner, because Node.js refuses to run TypeScript files inside a `node_modules` folder ([Node.js documentation](https://nodejs.org/docs/latest-v24.x/api/typescript.html#type-stripping-in-dependencies)), and a global npm package is in such a folder.

## Decisions

### BE-50. The host runner is built into one JavaScript file

**Status:** Superseded by BE-54

**Decision:** `npm run build -w @mcp-platform/host-runner` uses `esbuild` to create `dist/relay-host.mjs`. This file contains the runner and all its dependencies. It is the only file that the npm package needs, and the only code that `relay-host install` copies.

**Why:** the protected copy needs no `node_modules` folder, so there is only one file to copy, protect and check.

**Alternative rejected:** `tsc` output with a copy of all dependencies. It means many more files to copy and protect.

**Consequences:**
- `esbuild` is a development tool with a pinned version. It is not part of the installed runner.
- Only the host runner has a build step. The Hub, the Relay and the Launcher still run TypeScript directly.
- `dist/` is not in git. Build again before every publication and before every manual installation.
