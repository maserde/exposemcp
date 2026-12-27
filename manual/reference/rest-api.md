# REST API of the Hub

The Hub has a REST API at `https://<hub>/api/v1`. It is made for the console. The `hub` command uses the same routes over a local socket.

> [!WARNING]
> The API accepts only the session cookie of a browser login. MCP API keys do not work here. For automation on the Hub host, use the [`hub` command](hub-cli.md) with `--json`.

The running Hub describes its complete API, with all fields, as OpenAPI 3.1 at `GET /api/v1/openapi.json`. Only the owner can read it.

## General rules

| Topic | Rule |
| --- | --- |
| Format | JSON with camelCase fields. Times are UTC in ISO 8601 |
| Changes | Need the header `Origin` with the address of the Hub |
| Sensitive changes | Need a login of the last 10 minutes, otherwise `fresh_login_needed` |
| Empty values | `null`, the field is always there |
| Request size | At most 4 MiB |

### Lists

Lists use a cursor. `limit` is 50 by default and at most 100.

```json
{ "items": [], "nextCursor": null }
```

Send `nextCursor` as `?cursor=...` to get the next page.

### Errors

Errors follow Problem Details (RFC 9457) with the type `application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Request failed",
  "status": 404,
  "code": "mcp_not_found",
  "detail": "...",
  "requestId": "..."
}
```

A failed validation also has a list `errors` with `field` and `message`. All codes are on the page [Error codes](errors.md).

### Access

Users, groups, keys and clients use the same shape for access:

```json
{
  "access": [
    { "mcpId": "mcp_example", "includeFutureTools": false, "toolIds": ["tol_example"] }
  ]
}
```

Without `toolIds`, the MCP is given with its current tools.

## Owner routes

### Relays

| Route | Purpose |
| --- | --- |
| `GET /relays` | List |
| `POST /relays` | Create, with `name` |
| `GET /relays/{id}` | Read |
| `DELETE /relays/{id}` | Remove |
| `POST /relays/{id}/pairing-tokens` | Create a pairing token. It is returned once |
| `POST /hub-key-changes` | Replace the key of the Hub |

### MCPs and tools

| Route | Purpose |
| --- | --- |
| `GET /mcps` | List |
| `POST /mcps` | Add to a Relay, with `relayId`, `name`, `configuration` and `secrets` |
| `GET /mcps/{id}` | Read |
| `PATCH /mcps/{id}` | Change `exposed`, `hostname` or `logInputs` |
| `DELETE /mcps/{id}` | Forget an MCP that its Relay no longer offers |
| `GET /mcps/{id}/configuration` | Read the configuration from the Relay |
| `PUT /mcps/{id}/configuration` | Replace it, with `expectedRevision` |
| `DELETE /mcps/{id}/configuration` | Uninstall, with `?expectedRevision=` |
| `GET /mcps/{id}/tools` | Tools of one MCP |
| `GET /tools` | All tools, with the filter `review` |
| `PATCH /tools/{id}` | Mark as reviewed, with `{ "review": "reviewed" }` |

Secrets in `POST` and `PUT` must be [encrypted for the Relay](../internals/managed-mcp-changes.md#encrypted-secrets). The Hub does not accept them as readable text.

### API keys and clients

| Route | Purpose |
| --- | --- |
| `GET /api-keys` | List, with the filter `status` |
| `POST /api-keys` | Create, with `name`, `expiresAt`, `access` and `accessGroupIds`. The response contains `key` once |
| `GET /api-keys/{id}` | Read, without the key itself |
| `PATCH /api-keys/{id}` | Change the name, status or access |
| `DELETE /api-keys/{id}` | Delete |
| `GET /clients` | List, with the filter `status` |
| `GET /clients/{id}` | Read |
| `PATCH /clients/{id}` | Approve, block or change access |
| `DELETE /clients/{id}` | Forget |
| `GET /auto-approval` | Read the state |
| `PUT /auto-approval` | Turn on, with `mcpIds` as a list, or `null` for all exposed MCPs |
| `DELETE /auto-approval` | Turn off |

The routes `/oauth-grants` do the same as `/clients`.

### Users and access groups

| Route | Purpose |
| --- | --- |
| `GET /users` | List |
| `POST /users` | Add and invite a person |
| `GET /users/{id}` | Read |
| `PATCH /users/{id}` | Change access or groups |
| `DELETE /users/{id}` | Remove the person and block their apps |
| `GET /users/{id}/tools` | All tools of the person, with the source of each |
| `POST /users/{id}/invitations` | Send the invitation again |
| `GET /access-groups` | List |
| `POST /access-groups` | Create, with `name` and `access` |
| `GET /access-groups/{id}` | Read |
| `PATCH /access-groups/{id}` | Change the name or access |
| `DELETE /access-groups/{id}` | Delete |

To avoid lost changes, send the value that you read before: `expectedAccessGroupIds` for users and keys, or `expectedAccess` for groups. If it changed in between, the answer is `409` with `resource_changed`.

### Activity, integrations and addresses

| Route | Purpose |
| --- | --- |
| `GET /activity` | Tool calls, with the filters `userEmail`, `credentialId`, `mcpId`, `result`, `from` and `to` |
| `GET /integrations` | List |
| `GET`, `PUT`, `DELETE /integrations/workos` | WorkOS settings |
| `GET`, `PUT`, `DELETE /integrations/cloudflare` | Cloudflare settings |
| `GET`, `PUT`, `DELETE /integrations/loki` | Loki settings |
| `GET /public-addresses` | Compare the addresses with Cloudflare and WorkOS |
| `POST /public-addresses/repairs` | Repair them |

## Routes for every logged-in person

| Route | Purpose |
| --- | --- |
| `GET /session` | The current session |
| `DELETE /session` | Log out |
| `GET /me` | The own profile |
| `GET /me/mcps` | The own MCPs and tools |
| `GET /me/clients` | The own apps |
| `DELETE /me/clients/{id}` | Disconnect an own app |

## Routes for Relays

Relays use these routes themselves. The pairing token or a signature protects them.

| Route | Purpose |
| --- | --- |
| `POST /pairings` | Pair with a token |
| `PUT /relays/{id}/public-key` | Replace the key of a Relay |
| `GET /relay-connection` | Open the WebSocket |

## Routes outside of /api/v1

| Route | Host | Purpose |
| --- | --- | --- |
| `/health` | Hub | Health check |
| `/auth/login`, `/auth/callback` | Hub | Login |
| `/mcp` | MCP | The MCP endpoint |
| `/.well-known/oauth-protected-resource/mcp` | MCP | Login information for apps |
| `/.well-known/oauth-authorization-server/mcp` | MCP | The same for older apps |
