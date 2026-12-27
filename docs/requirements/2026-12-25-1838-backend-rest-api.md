# Backend: REST API for the frontend

- **Date:** 2026-12-25 18:38 WIB
- **Scope:** The Hub API used by the dashboard, MVP
- **Supersedes:** none. Extends BE-29 in [2026-12-25-1837-backend-web-framework.md](2026-12-25-1837-backend-web-framework.md)
- **Superseded by:** [2026-12-25-1947-backend-log-delivery-and-cli.md](2026-12-25-1947-backend-log-delivery-and-cli.md) (part of BE-30)
- **Current rules of BE-30:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21)

## Decisions

### BE-30. The dashboard API is a REST API

**Status:** Accepted, partly superseded by BE-43

**Decision:** The Hub offers a REST API to the frontend, and it follows REST conventions and best practices.

This does not apply to the MCP endpoint, the Relay WebSocket connection or the OAuth discovery documents. They follow their own protocols.

**Conventions (Accepted 2026-12-25):**

| Topic | Rule | Example |
|---|---|---|
| Base path | Versioned | `/api/v1` |
| Resources | Plural nouns in kebab-case, no verbs | `/api/v1/api-keys` |
| Methods | `GET` reads, `POST` creates, `PATCH` changes part, `PUT` replaces, `DELETE` removes | `DELETE /api/v1/api-keys/{id}` |
| State changes | Change the resource, not a custom action | `PATCH /api/v1/mcps/{id}` with `{ "exposed": true }` |
| Nesting | One level at most | `/api/v1/mcps/{id}/tools` |
| JSON fields | camelCase, times in UTC ISO 8601 | `"createdAt": "2026-12-25T11:40:00Z"` |
| Lists | Cursor pagination with a maximum page size, filters in the query | `?limit=50&cursor=...&status=online` |
| Errors | One format for all errors: Problem Details (RFC 9457) | `application/problem+json` |

**Status codes (Accepted 2026-12-25):**

| Code | Used when |
|---|---|
| 200, 201, 204 | Success, created (with a `Location` header), success without content |
| 202 | Accepted, but still running, for example the steps to expose an MCP (BE-18) |
| 400, 422 | The request cannot be read, or its values are not valid |
| 401, 403, 404 | Not logged in, not allowed, not found |
| 409 | Conflict with the current state, for example a duplicate name |
| 429 | Too many requests |
| 502, 503 | Cloudflare, WorkOS or a Relay failed or is not reachable |

**More rules (Accepted 2026-12-25):**
- Every route has a schema for its input and output. Fastify validates it.
- The OpenAPI document is generated from these schemas with the official Fastify plugin, so docs and code cannot differ.
- Secrets are never returned (BE-11). An API key is returned only once, when it is created (BE-09).
- Error messages do not contain internal details. The real error goes to the log.
- The API uses the login session in a secure cookie, with protection against cross-site requests. It does not accept MCP API keys.
- A breaking change needs a new version. Adding an optional field does not.
- The CLI uses the same services as the API, not the API itself (BE-16).

  > **Superseded by BE-43 (2026-12-25):** The CLI calls the API of the running Hub over a local socket.

**Why:** Conventions make the API predictable, and a generated OpenAPI document gives the frontend exact types.

**Consequence:** REST does not push live updates. The dashboard starts with polling for Relay status. A live channel is a later decision.

## References

- [RFC 9110: HTTP semantics](https://www.rfc-editor.org/rfc/rfc9110)
- [RFC 9457: Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457)
- [OpenAPI plugin for Fastify](https://github.com/fastify/fastify-swagger)
