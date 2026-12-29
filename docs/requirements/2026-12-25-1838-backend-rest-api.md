# Backend: REST API for the frontend

- **Date:** 2026-12-25 18:38 WIB
- **Scope:** The Hub API used by the console, MVP
- **Related:** BE-29, BE-43, BE-70, ENG-04

## Decisions

### BE-30. The dashboard API is a REST API

**Status:** Accepted

**Decision:** The Hub offers a REST API to the frontend, and it follows REST conventions. The current rules, status codes and shapes are in [ENGINEERING.md](../../ENGINEERING.md#rest-api).

- The OpenAPI document is generated from the route schemas with the official Fastify plugin, so docs and code cannot differ.
- The CLI calls the same API over a local socket (BE-43).
- Exception to "v1 does not break": the fields and error codes of MCP tool groups have only their new name (BE-90).

**Why:** Conventions make the API predictable, and a generated OpenAPI document gives the frontend exact types.

**Consequence:** REST does not push live updates. The console starts with polling for Relay status. A live channel is a later decision.

## References

- [RFC 9110: HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110)
- [RFC 9457: Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457)
- [OpenAPI plugin for Fastify](https://github.com/fastify/fastify-swagger)
