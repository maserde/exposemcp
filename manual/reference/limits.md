# Limits and timeouts

These values are fixed in the code, except where a setting is named. You cannot change them with a command.

## Tool calls

| Limit | Value |
| --- | --- |
| Duration of a tool call | 2 hours |
| Open calls for each Relay | 100 |
| Message between Hub and Relay | 16 MiB |
| Body of a request to the Hub | 4 MiB |
| Recorded inputs for each call | 16 KiB |

## Connection between Hub and Relay

| Limit | Value |
| --- | --- |
| Handshake | 10 seconds |
| Signature | Valid for 30 seconds, clocks may differ by 5 minutes |
| Heartbeat | Every 25 seconds |
| Wait before a new connection | 0.5 to 30 seconds |
| Pairing token | 15 minutes, one use |
| Saved changes of the Hub key | Newest 100 |

## MCPs on the Relay

| Limit | Value |
| --- | --- |
| Start of a program | 5 minutes |
| Connection to an address | 30 seconds |
| Health check | Every 15 seconds, with 10 seconds to answer |
| Wait before a new attempt | 1 to 30 seconds |
| Check for changed files | Every 2 seconds |

## Access and credentials

| Limit | Value |
| --- | --- |
| MCPs in one access change | 100 |
| MCP tool groups in one change | 100 |
| Tools for each MCP in one change | 1000 |
| Name of a credential | 100 characters |
| Label of an MCP tool group | 100 characters |
| Tool name in an MCP group link | 64 characters. The Hub warns about a longer name and never shortens it |
| Lifetime of an API key | 1 to 3650 days |

## Login

| Limit | Value |
| --- | --- |
| Time to finish a login | 10 minutes |
| Fresh login for sensitive changes | 10 minutes |
| Console provider check | On the first session request after 10 minutes since login or the last successful check. Logout skips this check |
| Console session in the database | 30 days from login or the last successful provider check. Logout, refusal or restore ends it sooner |
| Console cleanup | Every minute, up to 100 expired sessions |
| OIDC fresh `auth_time` | No earlier than 60 seconds before login started and no later than 60 seconds ahead of the Hub clock |
| OIDC discovery cache | 5 minutes for unchanged settings |
| OIDC request or invitation, WorkOS request timeout | 10 seconds |
| OAuth interaction and temporary login session | 10 minutes |
| Authorization code | 60 seconds |
| Hub access token and ID token | 10 minutes. Access also requires a live grant |
| Hub refresh token | 30 days per token. The Hub rotates it on renewal |
| OAuth grant | 365 days at most |
| Provider check during app renewal | A successful check for the same grant can be reused for less than 30 seconds. Concurrent checks share the result |
| Reuse of a rotated refresh token | Less than 30 seconds after first use for overlapping renewals. Reusing it after that window ends the grant |

The two 30-second windows do not extend an expired access token.

## App registration

| Limit | Value |
| --- | --- |
| Registration requests | 20 per IP address in a rolling hour. The Hub uses a valid `CF-Connecting-IP` or the socket address |
| Tracked addresses | 10,000. Unknown addresses are refused at capacity. The Hub checks for idle entries every minute |
| Unused registrations | 1,000 across the Hub. An unused registration expires after 1 hour |
| Client ID Metadata Document | Public HTTPS only, 5 KiB, 2.5-second fetch timeout |
| Client metadata cache | 100 entries, cache duration bounded between 30 seconds and 24 hours |
| OAuth cleanup | Every minute, one batch of up to 500 expired records. Runs do not overlap |

## Changes from the Hub

| Limit | Value |
| --- | --- |
| Wait for the answer of the Relay | 15 seconds |
| Open management requests for each Relay | 20 |
| Size of one change | 5 MiB |
| Secrets in one change | 50, each up to 8192 characters |

The limits for the fields of an MCP are in the [mcp.json reference](mcp-json.md#limits-for-changes-from-the-hub).

## Records and backups

| Limit | Value | Setting |
| --- | --- | --- |
| Activity list | 30 days, at most 500,000 rows | `ACTIVITY_DAYS` |
| Audit log | 90 days | `AUDIT_DAYS` |
| Recorded inputs | 30 days | `AUDIT_INPUTS_DAYS` |
| Application log | 7 days | None |
| Automatic copies of the database | Newest 7 of each kind | None |
| Password of an export | At least 12 characters | None |

## Lists

| Limit | Value |
| --- | --- |
| Page of an API list | 50 by default, at most 100 |
| `hub activity list` | 50 by default, at most 1000 |
