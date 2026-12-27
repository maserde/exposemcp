# Backend: web framework

- **Date:** 2026-12-25 18:37 WIB
- **Scope:** Web framework of the Hub, MVP
- **Related:** BE-13, BE-30, ENG-18

## Decisions

### BE-29. The Hub uses Fastify

**Status:** Accepted

**Decision:** The Hub uses Fastify 5 for the MCP endpoint, the Relay WebSocket endpoint and the console API. Routes call services, and services call repositories. The Relay has no web framework, because it only connects outward.

**Why:** Validation, JSON logging and an official WebSocket plugin are already available. The MCP SDK has an official add-on (`@modelcontextprotocol/fastify`).

**Alternatives rejected:**
- Express: validation and logging must be added separately.
- Hono: a different style, and its main advantage is running outside Node.js.
- NestJS: heavier than the Hub needs.
