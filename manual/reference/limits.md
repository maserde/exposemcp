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
| Lifetime of an API key | 1 to 3650 days |
| Apps that wait for approval | 100 |

## Login

| Limit | Value |
| --- | --- |
| Time to finish a login | 10 minutes |
| Fresh login for sensitive changes | 10 minutes |
| Tolerance for the end of an access token | 30 seconds |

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
