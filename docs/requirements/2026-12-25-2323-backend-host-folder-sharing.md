# Backend: folder sharing and warnings for host MCPs

- **Date:** 2026-12-25 23:23 WIB
- **Scope:** What `--allow` and `--as-user` protect on macOS, MVP

## Decisions

### BE-49. `--allow` shares a folder with a warning, and does not hide the other files

**Status:** Superseded by BE-53. There is no separate user. Every MCP can open all files of the user that runs the Relay.
