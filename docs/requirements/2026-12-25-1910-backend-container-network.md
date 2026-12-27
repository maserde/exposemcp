# Backend: network limits for MCP containers

- **Date:** 2026-12-25 19:10 WIB
- **Scope:** How an MCP container is kept away from the host and private network, MVP

## Decisions

### BE-40. A small network guard for each MCP container

**Status:** Superseded by BE-53. MCPs run on the host without network limits.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | Decide if the platform sets its own DNS servers. With the default DNS server of Colima, name lookup did not work in new containers, because every IPv6 (AAAA) lookup failed. Setting `network.dns` in `colima.yaml` fixed it | INF-01 |
