# Backend: packages for npx and uvx MCPs

- **Date:** 2026-12-25 18:55 WIB
- **Scope:** Image and package cache of container MCPs that use `npx` or `uvx`, MVP
- **Supersedes:** none. Extends BE-05 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md) and BE-32 in [2026-12-25-1842-backend-launcher.md](2026-12-25-1842-backend-launcher.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-36)

## Decisions

### BE-36. One common image, and a separate package cache for each MCP

**Status:** Superseded by BE-53

**Decision:** MCPs that use `npx` or `uvx` run from one common image that the project publishes. It contains Node.js, Python and `uv`. Each MCP has its own package cache on a Docker volume.

**Rules:**
- A cache is never shared between MCPs.
- Removing an MCP also removes its cache.
- Pinned versions are started from the cache.
- `@latest` is allowed for container MCPs, but the Relay shows a warning. For host MCPs it is not allowed (BE-05).

**Why:** Starts are fast after the first download, also without internet for pinned versions. A shared cache would break the separation in BE-05, because one MCP could change the packages of another and then read its secrets.

**Alternatives rejected:**
- Download at every start: slow, and no start without internet.
- One shared cache: one harmful MCP could change the others.

**Consequences:**
- More disk space, because the same package can be stored several times.
- The project must build and update the common image.
- The Launcher must allow these cache volumes, and only for the MCP they belong to.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Tested, passed (2026-12-25)** ([phase 4 result](../implementations/2026-12-25-2243-phase-4-result.md)). Original item: Test that `npx` and `uvx` start a pinned version from the cache without internet | BE-36 |
