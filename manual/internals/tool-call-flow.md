# Tool call flow in detail

A tool call passes three checks on the Hub before it reaches a Relay: the hostname, the credential and the tool. This page lists the steps in the order in which the code runs them.

## 1. Find the MCP

The Hub looks up the hostname. An unknown or hidden MCP gives `404`. The answer does not show whether the name exists.

## 2. Check the credential

The request needs an `Authorization: Bearer` header. Without a valid one, the answer is `401` with a `WWW-Authenticate` header. It tells the app where to find the login information, as the MCP specification requires.

| Credential | Checks |
| --- | --- |
| API key | The SHA-256 hash is known, the end date is in the future, and the key is not revoked |
| Access token | Hub signature (`RS256`), type `at+jwt`, Hub issuer, exact MCP audience, issue and expiry times, subject, client ID, `mcp` scope and `grant_hash` |

The Hub checks for a live grant and client. A token from the login provider cannot replace a [Hub access token](login-and-oauth.md).

## 3. Find the client and its access

This step is only for access tokens. The Hub does this in order:

### 1. Find the client

By the user ID and the client ID. An unknown app of the owner gets `401` and logs in again, because only **Allow** gives it access. An unknown app of a listed person is recognized by its redirect addresses, or saved in step 4.

### 2. Refuse a blocked client

A revoked client gets `403` with `access_denied`.

### 3. Check for a disconnect

After a user disconnected the app, only a newer token is accepted.

### 4. Connect a user on the list

Listed access requires a verified and current email. The Hub saves a new app of the person here, or recognizes it by its redirect addresses. The app follows the person's access unless it is blocked.

### 5. Refuse a person who is not listed

A person who is not the owner and not on the users list gets `403` with `access_denied`. The Hub checks the list at every request.

### 6. Look up the access

Without access to this MCP, the answer is `403` with `access_denied`.

The Hub reads the access from its database at every request. That is why a change counts from the next request.

## 4. Check the tool

`tools/list` returns only the allowed tools. For `tools/call`, a blocked tool and an unknown tool give the same error, `tool_not_found`.

## 5. Call the Relay

The Hub sends a `call` message over the open WebSocket, with the request ID, the MCP, the tool and the inputs. The Relay calls the MCP and sends progress and the result back. The Hub answers the client as a stream, so long calls keep the connection open.

| Limit | Value |
| --- | --- |
| Open calls for each Relay | 100 |
| Duration of a tool call on the Relay | 2 hours |
| Size of one message between Hub and Relay | 16 MiB |

If the client stops the request or cancels the call, the Hub tells the Relay, and the Relay cancels it at the MCP.

**A call is never repeated automatically.** If the connection breaks, the tool may already have run.

## 6. Record the call

The Hub writes these records:

1. A log line `tool_call_started` before the call
2. A log line `tool_call_finished` or `tool_call_failed` after it
3. A row in the activity list and a line in the audit log

A failure of the activity list or the audit log is logged, and it never changes the result for the client.

## Errors of a tool call

These errors are MCP protocol errors. The message contains the code and the request ID, and `data` has both as fields.

| Code | Meaning |
| --- | --- |
| `relay_offline` | The Relay is not connected |
| `connection_lost` | The connection broke during the call. The tool may already have run |
| `mcp_not_found` | The Relay does not have this MCP |
| `mcp_unavailable` | The Relay has the MCP, but cannot reach it |
| `tool_not_found` | The tool does not exist, or this client may not use it |
| `too_many_calls` | 100 calls are already open for this Relay |
| `message_too_large` | The inputs or the result are too large |
| `cancelled` | The client stopped the call |
| `internal_error` | An unexpected error. The log has the cause |

If the tool itself reports an error, the client receives it as a normal tool result with `isError`. The activity list shows it as `failed`.
