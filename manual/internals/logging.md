# Logging and audit records

The Hub and the Relay write logs as JSON lines, one file for each day. The Hub also writes an audit log. All lines of one flow have the same `requestId`, on both sides.

## Files

| File | Content | Where |
| --- | --- | --- |
| `app-<date>.log` | Normal events and errors | Hub and Relay |
| `audit-<date>.log` | Tool calls and changes | Hub |
| `audit-inputs-<date>.log` | Encrypted tool inputs, only if turned on | Hub |

## Fields of a log line

| Field | Meaning |
| --- | --- |
| `time` | UTC time |
| `level` | `error`, `warn`, `info` or `debug` |
| `service` | `hub` or `relay` |
| `event` | A fixed name, such as `tool_call_started` |
| `message` | A sentence for people |
| `requestId` | Connects the lines of one request |
| `relayId`, `mcp` | What it is about |
| `durationMs` | How long it took |
| `error` | The real cause, with type and code |

## Audit log

A tool call has the event `tool_called` and these fields: `credentialId`, `credentialName`, `clientId`, `relayId`, `mcp`, `mcpToolGroupId`, `mcpToolGroup`, `tool`, `result`, `code` and `durationMs`. The two group fields are `null` when there is no group.

A change has an actor, the ID of the changed resource and details:

| Actor | Meaning |
| --- | --- |
| `local_cli` | The `hub` command |
| `owner` | The owner, through the API |
| `user` | A user, through the API |
| `auto_approval` | The Hub admitted a client app by itself |
| `relay` | A Relay, for example when it changed its key |

For a management change through the console API, `actorId` is the listed user ID or the owner's login provider ID, and `actorEmail` is the session email. Both are `null` on local CLI changes. A role assignment also records `details.roleId`, which is `null` when the assignment is removed. The local provider change records `login_provider_changed` with the previous and next provider identities.

## Login diagnostics

Use `requestId` to follow a login. `oauth.allowed` and `oauth.cancelled` record consent decisions. `client_connection_refused` is a warning that the Hub refused to connect an app: the person is not on the users list, the app is blocked, or the owner has not logged in to the Hub once. It does not contain the email. `client_admitted` and `client_recognized` record a new client app and an app that registered again. `oauth.refused` means a renewal was refused. `oauth.unavailable` means the provider could not complete the check. `oauth.limit` reports an address registration limit. See [token refusal reasons](../reference/errors.md#oauth-for-ai-apps) for `token_refused`.

The Hub selects diagnostic fields instead of logging whole provider errors. For a URL client ID, OAuth events record the hostname rather than the query string.

**Tool results are never written to any log.**

## Hidden values

- The loggers replace the fields `token`, `authorization`, `privateKey`, `password`, `secret` and `apiKey`.
- The Relay replaces the secrets of an MCP in its output and in error messages. Very short values are not replaced, because the logs would become unreadable: fixed values under 8 characters, and values from variables under 4 characters. Secrets of program MCPs from the Hub are always replaced.
- The output of an MCP with an address and secrets from the Hub is not logged at all.

The output of a program MCP is logged at the level `debug`. If it fails, the error contains its last 10 lines.

## Retention

| Data | Kept | Setting |
| --- | --- | --- |
| Application log | 7 days | Fixed |
| Audit log | 90 days | `AUDIT_DAYS` |
| Recorded inputs | 30 days | `AUDIT_INPUTS_DAYS` |
| Activity list | 30 days, at most 500,000 rows | `ACTIVITY_DAYS` |
| All log files with Loki | 7 days | Fixed |

The Hub cleans up every hour.

## Sending to Loki

| Property | Value |
| --- | --- |
| Address | `<url>/loki/api/v1/push`, only HTTPS |
| Login | Basic authentication, optional |
| Tenant | Header `X-Scope-OrgID`, optional |
| Batch | Up to 250 lines or 1 MiB |
| Interval | The Hub looks for new lines every second |
| After a failure | Waits longer each time, up to 60 seconds |

The Hub saves its position after each accepted batch. After a crash, it can send a batch twice. Recorded inputs are decrypted before they are sent.
