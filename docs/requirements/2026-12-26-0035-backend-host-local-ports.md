# Backend: local ports for host MCPs

- **Date:** 2026-12-26 00:35 WIB
- **Scope:** Which programs on the same machine a host MCP can connect to, MVP

## Decisions

### BE-51. The separate user cannot connect to local ports, except approved ones

**Status:** Superseded by BE-53. There is no separate user and no firewall. An MCP can connect to every local port, also to programs that need no login, such as the MCP server of an IDE.
