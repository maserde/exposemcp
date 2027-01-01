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

## Management routes

The owner can use all management routes. A listed user with a custom role can use routes for their actions. The console shows only what these actions allow. `manage`, `configure` and `assign` include `read` in the same area.

| Area | Actions |
| --- | --- |
| Relays | `relays.read` for reads; `relays.manage` for changes and pairing tokens |
| MCPs and tools | `mcps.read` for reads; `mcps.manage` for catalog, exposure and review changes; `mcps.configure` for adding MCPs and all configuration routes, including reads |
| Clients and API keys | `clients.read`, `clients.manage`, `api_keys.read`, `api_keys.manage` |
| Users and MCP tool groups | `users.read`, `users.manage`, `mcp_tool_groups.read`, `mcp_tool_groups.manage` |
| Activity | `activity.read` |
| Integrations and public addresses | `integrations.read` for reads |
| Roles | `roles.read` for reads; `roles.manage` for role changes; `roles.assign` for user assignments |

Hub key changes, auto-approval, integration changes, public address repairs and the OpenAPI document remain owner-only. Delegates cannot change or delete the owner's clients.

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
| `POST /api-keys` | Create, with `name`, `expiresAt`, `access` and `mcpToolGroupIds`. The response contains `key` once |
| `GET /api-keys/{id}` | Read, without the key itself |
| `PATCH /api-keys/{id}` | Change the name, status or access |
| `DELETE /api-keys/{id}` | Delete |
| `GET /clients` | List, with the filter `status` |
| `GET /clients/{id}` | Read |
| `PATCH /clients/{id}` | Unblock, block or change `access` and `mcpToolGroupIds` |
| `DELETE /clients/{id}` | Forget |
| `GET /auto-approval` | Always returns `enabled: true` and `mcpIds: null` |
| `PUT /auto-approval` | Without a list, it changes nothing. With a list, it returns `409 auto_approval_always_on` |
| `DELETE /auto-approval` | Returns `409 auto_approval_always_on` |

The routes `/oauth-grants` do the same as `/clients`. The field `rememberApp` of a client comes from its redirect addresses, and a PATCH does not change it.

### Users and MCP tool groups

The old `/api/v1/access-groups` collection and item paths remain aliases. Both paths use the new fields, action names and errors. New `Location` headers use `/api/v1/mcp-tool-groups`.

| Route | Purpose |
| --- | --- |
| `GET /users` | List |
| `POST /users` | Add and invite a person |
| `GET /users/{id}` | Read |
| `PATCH /users/{id}` | Change access or groups |
| `DELETE /users/{id}` | Remove the person and block their apps |
| `GET /users/{id}/tools` | All tools of the person, with the source of each |
| `POST /users/{id}/invitations` | Retry delivery or return the login link before the account is connected |
| `PUT /users/{id}/role` | Assign a role with `{ "roleId": "rol_example" }` or remove it with `{ "roleId": null }`. Returns the user |
| `GET /mcp-tool-groups` | List |
| `POST /mcp-tool-groups` | Create, with `name` and `access` |
| `GET /mcp-tool-groups/{id}` | Read |
| `PATCH /mcp-tool-groups/{id}` | Change the name, the access, the `label`, the `link` or the `prefixes` |
| `DELETE /mcp-tool-groups/{id}` | Delete |

To avoid lost changes, send the value that you read before: `expectedMcpToolGroupIds` for users and keys, or `expectedAccess` for groups. If it changed in between, the answer is `409` with `resource_changed`.

A group has these fields for its [group link](../concepts/access-control.md#mcp-group-link):

| Field | Meaning |
| --- | --- |
| `label` | A readable text, or `null`. Send `null` to remove it |
| `link` | In a response: `enabled`, `hostname` and `url`. `hostname` and `url` are `null` until the link has an address, and stay while the link is off. In a PATCH: `enabled` and `slug` |
| `prefixes` | In a response: `mcpId` and `prefix` for each MCP. In a PATCH: send `prefix: null` to use the MCP name again |
| `hiddenMcpIds` | The hidden MCPs of the group. The link leaves them out |
| `userCount`, `apiKeyCount`, `clientCount` | Who has the group |

User responses include `roleId`, which is `null` when unassigned. User POST and PATCH do not accept it.

`POST /users` returns `201` with an `invitation` object. Read `status`: `sent` has `reason: null`, `link_only` has `loginUrl` and means no email was sent, and `failed` has a `reason`. Delivery failure does not undo creation. Changing access sends nothing.

`POST /users/{id}/invitations` returns `200` with the delivery object itself (`sent` or `link_only`). A failure returns a [request error](errors.md#people-and-credentials), not a saved user with `failed`.

### Roles

| Route | Purpose |
| --- | --- |
| `GET /roles` | List custom roles, paged |
| `GET /roles/{id}` | Read a role |
| `POST /roles` | Create with `name` and one or more `actions` |
| `PATCH /roles/{id}` | Change `name` or replace `actions`; optionally send `expectedActions` to detect a stale edit |
| `DELETE /roles/{id}` | Delete a role with no assignments |

A role returns `id`, `name`, `actions`, `userCount`, `createdAt` and `updatedAt`. Its `actions` are the saved choices, not the implied actions. Role writes and assignments need a recent login. A delegate cannot assign a role to themselves, edit their own role, or grant an action they do not hold.

### Activity, integrations and addresses

| Route | Purpose |
| --- | --- |
| `GET /activity` | Tool calls, with the filters `userEmail`, `credentialId`, `mcpId`, `result`, `from` and `to` |
| `GET /integrations` | List |
| `GET`, `PUT`, `DELETE /integrations/workos` | WorkOS settings |
| `GET`, `PUT`, `DELETE /integrations/keycloak` | Keycloak settings. Send `issuerUrl`, `clientId` and `clientSecret` on PUT |
| `GET`, `PUT`, `DELETE /integrations/oidc` | Same fields, with optional `invitationUrl` (defaults to `null`) |
| `GET`, `PUT`, `DELETE /integrations/cloudflare` | Cloudflare settings |
| `GET`, `PUT`, `DELETE /integrations/loki` | Loki settings |
| `GET /public-addresses` | Check Cloudflare resources and any managed WorkOS callback |
| `POST /public-addresses/repairs` | Repair them |

The API can update credentials for the active provider and issuer. Only the [local CLI](hub-cli.md#setup-and-integrations) can switch them.

## Session and personal routes

| Route | Purpose |
| --- | --- |
| `GET /session` | The current session. `role` remains `owner` or `user`. `customRole` is `{ "id": "rol_example", "name": "activity-reader" }` or `null`. `actions` lists the effective actions, including implied actions; the owner has all actions |
| `DELETE /session` | Ends the local session. Follow `logoutUrl` in the response to finish logout |
| `GET /me` | The own profile |
| `GET /me/mcps` | The own MCPs and tools |
| `GET /me/clients` | The own apps |
| `DELETE /me/clients/{id}` | End the user's grants for this app in the Hub |

Both built-in roles can use `/session`. The `/me` routes are for listed users, including people with a custom role.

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
| `GET /.well-known/oauth-protected-resource`, `GET /.well-known/oauth-protected-resource/mcp` | MCP | The MCP resource address, Hub issuer and scopes |
| `GET /.well-known/oauth-authorization-server` | Hub or exposed MCP | Hub authorization server metadata |
| `GET /.well-known/oauth-authorization-server/mcp` | MCP | Hub metadata for older apps |
| `GET /oauth/authorize` | Hub | Start authorization for one address (an MCP or a group link) |
| `GET /oauth/login/{uid}`, `GET` and `POST /oauth/login/{uid}/consent` | Hub | Browser login and consent |
| `POST /oauth/register` | Hub | Register an app |
| `POST /oauth/token` | Hub | Exchange a code or renew tokens |
| `POST /oauth/revoke` | Hub | Revoke a token of the requesting client |
| `GET /oauth/jwks` | Hub | Public signing keys |
