# Backend: packages for npx and uvx MCPs

- **Date:** 2026-12-25 18:55 WIB
- **Scope:** Image and package cache of container MCPs that use `npx` or `uvx`, MVP

## Decisions

### BE-36. One common image, and a separate package cache for each MCP

**Status:** Superseded by BE-53. MCPs run directly on the host, without a common image or separate caches.
