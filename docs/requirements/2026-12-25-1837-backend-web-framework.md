# Backend: web framework

- **Date:** 2026-12-25 18:37 WIB
- **Scope:** Web framework of the Hub, MVP
- **Supersedes:** none. Extends BE-13 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** none

## Decisions

### BE-29. The Hub uses Fastify

**Status:** Accepted

**Decision:** The Hub uses Fastify 5 for the MCP endpoint, the Relay WebSocket endpoint and the dashboard API. The Relay has no web framework, because it only connects outward.

**Why:** It is close to the Express style, and validation, JSON logging and an official WebSocket plugin are already available. The MCP SDK has an official Fastify add-on (`@modelcontextprotocol/fastify`).

**Alternatives rejected:**
- Express: validation and logging must be added separately.
- Hono: a different style, and its main advantage is running outside Node.js.
- NestJS: heavier than the Hub needs.

**Details (Accepted 2026-12-25):** Clear layers: routes call services, and services call repositories.
