# Infrastructure: Compose files

- **Date:** 2026-12-25 18:59 WIB
- **Scope:** How the platform is started with Docker Compose, MVP
- **Related:** INF-05, BE-53

## Decisions

### INF-01. One Compose file for the Hub, one for the Relay, and one that includes both

**Status:** Accepted, but INF-05 replaces the three files with one `compose.yml` for the Hub.

**Still true:** before setup is finished, `cloudflared` waits and logs "waiting for setup". It does not restart again and again. The Relay also waits for its pairing, outside Docker.

**Risk:**
- **High:** with the Hub and a Relay on one machine, every terminal MCP can also control the Hub through Docker (BE-16, BE-53).
