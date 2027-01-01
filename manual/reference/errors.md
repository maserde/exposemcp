# Error codes

Use the code to find the meaning here. When a request ID is available, find the cause with `hub logs --request <id>`. OAuth responses use `error` rather than the REST `code` field.

## Tool calls

These codes are in the MCP error of a tool call.

| Code | Meaning | What to do |
| --- | --- | --- |
| `relay_offline` | The Relay is not connected | Check `npx @exposemcp/relay status` |
| `connection_lost` | The connection broke during the call | Check whether the tool ran before you repeat it |
| `mcp_not_found` | The Relay does not have this MCP | Check `mcp.json` |
| `mcp_unavailable` | The Relay cannot reach the MCP | Read the log of the Relay |
| `tool_not_found` | The tool does not exist or is not allowed | Check the access of the client |
| `too_many_calls` | 100 calls are open for this Relay | Wait and try again |
| `message_too_large` | Inputs or result are over the limit | Ask for less data |
| `cancelled` | The client stopped the call | Nothing |
| `internal_error` | An unexpected error | Read the logs |

## MCP endpoint

| Code | Status | Meaning |
| --- | --- | --- |
| `unauthenticated` | 401 | No valid token or API key, or an app of the owner that the Hub does not know. The app logs in again. The Bearer challenge reports `invalid_token` and the metadata address |
| `integration_unavailable` | 503 | The login provider is unavailable. Retry later |
| `access_denied` | 403 | The client is blocked, has no access to this MCP, or the person is not on the users list |
| `not_found` | 404 | No exposed MCP has this hostname |

## OAuth for AI apps

Authorization errors can return to the app in a redirect. Do not treat these as REST errors.

| Error | Meaning and next step |
| --- | --- |
| `invalid_target` | Supply one exact, exposed MCP URL. A hidden MCP cannot renew |
| `invalid_request` | Check the authorization parameters, including PKCE |
| `invalid_redirect_uri` | Check the app callback. HTTP outside loopback is refused (`400` at registration) |
| `invalid_client` | Check client authentication or the public HTTPS client metadata document |
| `invalid_client_metadata` | Check the fields in the client document and the matching client ID |
| `invalid_grant` | Code, verifier or refresh grant rejected (`400`). Start a fresh login |
| `access_denied` | The person cancelled login or consent |
| `temporarily_unavailable` | Registration limit (`429`) or provider outage during renewal (`400`). Retry later. An outage preserves the grant |
| `server_error` | Unexpected OAuth failure. Check the Hub logs |

The log event `token_refused` distinguishes `expired`, `wrong_audience` (another MCP), `bad_signature`, `invalid_token` (other validation failure), `no_live_grant` and `no_client`. These are diagnostic reasons, not separate HTTP responses.

Provider diagnostics can also include `unauthorized_client` (client not allowed), `invalid_scope` (scope not supported) or `unsupported_grant_type` (flow not supported). `login_required` is the expected answer to the Keycloak setup probe without a browser session.

## Login and session

| Code | Status | Meaning |
| --- | --- | --- |
| `unauthenticated` | 401 | No valid session |
| `login_expired` | 400 | The login took more than 10 minutes. Start again |
| `login_not_allowed` | 403 | This account cannot log in. The log has the reason |
| `login_failed` | 400, 502 | Cancelled or missing code, or an invalid provider answer. Check the ID token, email, refresh token and `auth_time` |
| `owner_required` | 403 | Only the owner can do this |
| `action_required` | 403 | The session lacks the action named in the error |
| `user_required` | 403 | Only a user on the list can do this |
| `fresh_login_needed` | 403 | Log in again, then repeat the change |
| `wrong_origin` | 403 | The request does not come from the address of the Hub |

## Requests in general

| Code | Status | Meaning |
| --- | --- | --- |
| `invalid_request` | 400 | The request cannot be read |
| `validation_failed` | 422 | One or more fields are not valid. See `errors` |
| `not_found` | 404 | The route or resource does not exist |
| `resource_changed` | 409 | It changed after you read it. Read it again |
| `internal_error` | 500 | An unexpected error |

## Relays and MCPs

| Code | Status | Meaning |
| --- | --- | --- |
| `relay_not_found` | 404 | No Relay has this ID |
| `relay_name_taken` | 409 | Another Relay has this name |
| `pairing_token_invalid` | 401 | The token is wrong, used or older than 15 minutes |
| `key_change_refused` | 403 | The signature of the key change is not valid |
| `relay_offline` | 503 | The Relay is not connected |
| `relay_management_not_supported` | 409 | The Relay is too old for this. Update it |
| `relay_management_not_allowed` | 409 | The management level does not allow it |
| `relay_change_failed` | 502 | The Relay could not save the change |
| `relay_change_unknown` | 502 | No answer. Check the result before you repeat |
| `secret_not_readable` | 422 | The Relay restarted in between. Repeat the command |
| `mcp_not_found` | 404 | No MCP has this ID |
| `mcp_name_taken` | 409 | The Relay already has an MCP with this name |
| `mcp_in_use` | 409 | The Relay still offers the MCP. Uninstall it first |
| `hostname_taken` | 409 | Another MCP or the Hub uses this hostname |
| `tool_not_found` | 404 | No tool has this ID |

## People and credentials

| Code | Status | Meaning |
| --- | --- | --- |
| `user_exists` | 409 | The person is already on the list |
| `user_not_found` | 404 | No person has this ID |
| `invitation_refused` | 422, 502 | The provider refused delivery. An own OIDC endpoint returning `4xx` gives `422` |
| `invitation_not_needed` | 409 | The listed person already connected their account |
| `client_not_found` | 404 | No app has this ID |
| `client_blocked` | 409 | The owner blocked this app, so the user cannot disconnect it |
| `client_follows_user` | 409 | This app uses the access of its user. Change the user |
| `auto_approval_always_on` | 409 | Auto-approval cannot be changed. Apps of the owner always connect after **Allow** |
| `credential_not_found` | 404 | No credential has this ID |
| `api_key_revoked` | 409 | A revoked key cannot become active again |
| `mcp_tool_group_exists` | 409 | A group with this name exists |
| `link_enabled` | 409 | The slug cannot change while the link is on. Turn the link off first |
| `prefix_not_unique` | 409 | Two MCPs of the group have the same prefix. Choose another prefix |
| `mcp_tool_group_not_found` | 404 | No group has this ID |
| `action_not_held` | 403 | The role has actions the caller does not hold. The error names them |
| `own_role_change` | 403 | The caller cannot edit their own role or change their own assignment |
| `access_not_held` | 403 | The caller does not hold the required MCP or tool access. The error names the IDs |
| `owner_client` | 403 | A delegate cannot change or delete an app of the owner |
| `role_not_found` | 404 | No role has the ID in the path. An unknown assignment `roleId` returns `validation_failed` instead |
| `role_exists` | 409 | A role with this name exists |
| `role_in_use` | 409 | The role is still assigned. The error gives the number of people |

## Setup and other services

| Code | Status | Meaning |
| --- | --- | --- |
| `setup_needed` | 409, 503 | Run `hub setup` first |
| `integration_test_failed` | 422 | The service refused the new settings. They were not saved |
| `integration_not_configured` | 404 | This integration is not set up |
| `integration_unavailable` | 503 | The login provider or another integration is unavailable. A failed console check during an outage keeps the session |
| `login_provider_change_required` | 409 | Set up the Hub before updating credentials. For a different provider or issuer use `hub login-provider change` locally |
| `public_address_incomplete` | 502 | The change is saved, but a step failed. Run `hub addresses repair` |
| `activity_unavailable` | 503 | The activity list cannot be read. Tool calls still work |
