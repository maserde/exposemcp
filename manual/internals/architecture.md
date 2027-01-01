# Architecture and code structure

ExposeMCP is one repository with four npm workspaces, written in TypeScript. Node.js 24 runs the source files directly, without a build step. Only the Relay is also built into one file, so that npm can deliver it.

## Packages

| Package | Purpose | How it is delivered |
| --- | --- | --- |
| `packages/hub` | The public service and the `hub` command | Docker image `ghcr.io/maserde/exposemcp-hub` |
| `packages/relay` | The private service and its command | npm package `@exposemcp/relay` |
| `packages/shared` | Messages between both parts, identity, backups and logging | Used by both |
| `packages/console` | Web interface of the Hub, and a prototype of its pages with sample data | One HTML file in the Hub image, without the prototype |
| `packages/dummy-mcp` | An MCP server for tests | Not delivered |

The Hub never imports the Relay, and the Relay never imports the Hub. Both know only the messages in `shared`.

## Main libraries

| Library | Used for |
| --- | --- |
| Fastify | HTTP server of the Hub |
| Kysely with better-sqlite3 | Database queries |
| Zod | Checks of all input, and the OpenAPI document |
| Official MCP SDK (client and server) | The MCP protocol on both sides |
| ws, `@fastify/websocket` | The WebSocket between Hub and Relay |
| jose | Signatures, tokens and encryption |
| age-encryption | Encrypted exports |
| `oidc-provider` | Hub authorization, client registration and app tokens |
| `openid-client` | Login through Keycloak or your own OIDC backend |
| `@fastify/session` | Console sessions in the Hub database |
| WorkOS SDK | AuthKit login, invitations and the WorkOS callback |
| Cloudflare SDK | Tunnel and DNS records |
| Pino | Logs |

ExposeMCP does not contain its own cryptography. Its own code only decides rules, such as which credential can use which tool.

## Inside the Hub

The Hub is one program that is divided into feature modules. Each module has its own folder in `packages/hub/src/modules/` with all its layers:

```mermaid
flowchart LR
    R[Routes: HTTP only] --> S[Services: rules]
    S --> D[Repositories: SQL only]
    S --> I[Integrations: login provider, Cloudflare, Loki]
```

| Folder | May import |
| --- | --- |
| `server/` | Modules, integrations and base parts |
| `cli/`, `setup/` | Modules, integrations and base parts |
| `modules/` | Other modules without a cycle, integrations and base parts |
| `integrations/` | Only base parts |
| Base parts: `http/`, `db/`, `audit/`, `identity/`, `settings/` | Only other base parts, without a cycle |

`npm run check` refuses an import in a wrong direction.

## How requests are separated

The Hub looks at the hostname of each request first:

| Host | Reachable routes |
| --- | --- |
| Hub hostname | Login, OAuth endpoints, REST API, pairing and the WebSocket of the Relays |
| Hostname of an exposed MCP | `/mcp` and the OAuth discovery documents |
| Local socket file | The management routes of the REST API, unrestricted for the `hub` command |

## Database

The Hub uses SQLite with foreign keys and write-ahead logging (WAL). The queries are also tested on PostgreSQL, but the Hub does not run on PostgreSQL yet.

| Tables | Content |
| --- | --- |
| `relays`, `pairing_tokens` | Relays, their public keys, and hashes of open pairing tokens |
| `mcps`, `tools` | Known MCPs and their reviewed tools |
| `credentials`, `credential_clients` | API keys and apps, and the client IDs of an app |
| `credential_mcps`, `credential_tools` | Direct access of a credential |
| `users`, `user_mcps`, `user_tools` | People on the list and their direct access |
| `mcp_tool_groups`, `mcp_tool_group_mcps`, `mcp_tool_group_tools` | Groups and what they allow |
| `user_mcp_tool_groups`, `credential_mcp_tool_groups` | Who has which group |
| `external_resources` | Cloudflare resources and the managed WorkOS callback when applicable |
| `oauth_records`, `oauth_logins` | OAuth records and the provider login for a grant |
| `console_sessions` | Console session ID hashes, encrypted data and expiry times |
| `settings` | Hub settings and encrypted integration secrets |

The activity list is in its own file, `activity.sqlite`. A problem with it never stops a tool call.
