# Backend: OS user for host MCPs

- **Date:** 2026-12-25 18:17 WIB
- **Scope:** Which OS user the host runner uses to start host processes, MVP
- **Related:** BE-16, BE-53

## Decisions

### BE-20. The OS user is chosen at approval, and the default is a separate user

**Status:** Superseded by BE-53. All MCPs run as the OS user of the Relay, without a separate user. A terminal MCP can therefore control the Hub through Docker if both run on the same machine (BE-16).
