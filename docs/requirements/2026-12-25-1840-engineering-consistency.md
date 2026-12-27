# Engineering: consistent names and API shapes

- **Date:** 2026-12-25 18:40 WIB
- **Scope:** Names in all code and docs, and request and response shapes of the Hub API
- **Supersedes:** none. Extends ENG-01 in [2026-12-25-1837-engineering-principles.md](2026-12-25-1837-engineering-principles.md) and BE-30 in [2026-12-25-1838-backend-rest-api.md](2026-12-25-1838-backend-rest-api.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (three terms of the glossary), [2026-12-26-2330-engineering-console-name.md](2026-12-26-2330-engineering-console-name.md) (the word "dashboard")
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decisions

### ENG-04. Learn the existing names and shapes before adding new ones

**Status:** Accepted

**Decision:** Names, terms, and request and response shapes are the same across the whole project. Before deciding a name or shape, read the existing code and follow what is there.

**Steps before adding or changing a route:**
1. Read BE-30 and the glossary below.
2. Find the routes and schemas for the same resource, then for similar resources.
3. Reuse the existing schema. Extend it if a field is missing. Do not create a second shape for the same thing.
4. If nothing similar exists, use the base shapes below.
5. If the existing code is inconsistent or conflicts with a decision, tell the user. Do not add a third variant.

**Rules:**
- One thing has one name in the code, database, API, CLI, dashboard and docs.

  > **Superseded by ENG-17 (2026-12-26):** The dashboard is now called "console".

- The same field has the same name, type and meaning in every response.
- A resource has the same shape in a list, a single read, a create and an update response.
- Shared schemas are defined once and reused. TypeScript types are derived from them.

## Glossary

Use these terms. Add a term here when a new concept appears.

> **Superseded by ENG-21 (2026-12-27):** The current glossary is in [ENGINEERING.md](../../ENGINEERING.md#glossary). New terms are added there.

| Term | Meaning | Do not use |
|---|---|---|
| **Hub** | The public service | server, gateway |
| **Relay** | The private service next to the MCPs | agent, node, worker |
| **Launcher** | The container that starts MCP containers for the Relay (BE-32) | spawner, orchestrator |
| **Host runner** | The service outside Docker that starts host MCPs | host agent |
| **MCP** | One MCP server that a Relay offers | service, integration |
| **Tool** | One function of an MCP | action, command |
| **Client** | An app that calls MCPs, such as Claude | consumer, user, grant |
| **User** | A person on the list, who can log in and whose clients get access without waiting (BE-60, BE-65) | allowed user, member |
| **Console** | The web interface of the Hub, for the owner and for users (ENG-17) | dashboard, platform, admin panel |
| **Role** | `owner` or `user`: what a person can do in the console (BE-65) | permission, access group |
| **Access group** | A named set of MCPs and tools for users and API keys (BE-62) | role, team, user group |
| **Credential** | What a client uses to get access: an OAuth grant or an API key | token (for the general term) |
| **API key** | A credential for scripts | static token, access key |
| **Integration** | WorkOS, Cloudflare or Loki | provider, connector |
| **Owner** | The person who manages the Hub | admin, user |
| **Invite** | Ask WorkOS to send the invitation email to a user (BE-77) | add, allow |
| **Disconnect** | A user ends the login of their own client. It can connect again with a new login (BE-75) | revoke, block |
| **Expose / hide** | Make an MCP public, or private again | publish, enable |
| **Approve** | Allow a host MCP or a new client | accept, confirm |
| **Management level** | What a Relay lets the Hub change in its MCPs: `off`, `url` or `all` (BE-79) | permission, mode, trust level |
| **Pair / unpair** | Connect a Relay to the Hub, or remove it | register, link |

> **Superseded by BE-53 (2026-12-26):** The terms Launcher and host runner are gone, and "Approve" is only used for a new client.

## Base shapes (Accepted 2026-12-25)

There is no code yet, so the first routes use these shapes.

One resource, returned directly:

```json
{
  "id": "mcp_01",
  "name": "grafana",
  "relayId": "rly_01",
  "exposed": true,
  "status": "online",
  "createdAt": "2026-12-25T11:40:00Z",
  "updatedAt": "2026-12-25T11:40:00Z"
}
```

A list:

```json
{
  "items": [],
  "nextCursor": null
}
```

An error (RFC 9457):

```json
{
  "type": "about:blank",
  "title": "Validation failed",
  "status": 422,
  "code": "validation_failed",
  "detail": "One or more fields are not valid.",
  "errors": [{ "field": "expiresAt", "message": "Must be in the future." }]
}
```

> **Extended by BE-34 (2026-12-25):** Every error also contains `"requestId"`, so it can be found in the logs.

- `id` is always text. References to another resource end in `Id`.
- Times end in `At`. Yes/no fields have no prefix, such as `exposed`.
- Fixed values, such as `status` and `code`, are lowercase with underscores.
- An empty value is `null`. The field is not left out.
