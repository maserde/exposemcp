# Configure your own OIDC backend

Use OpenID Connect (OIDC) to prove who signed in. Your backend serves one client, the Hub. The Hub handles AI app registration and tokens.

> [!WARNING]
> Never confirm an email without checking it. A false confirmation can give another person access to a user's tools or control of the Hub.

## What your backend must support

1. Publish `/.well-known/openid-configuration` below your issuer address. Return the exact `issuer`, including its path and any trailing slash. Provide `authorization_endpoint`, `token_endpoint` and `jwks_uri` for the public signing keys. Use HTTPS without credentials, query or fragment. HTTP is only for local tests on `localhost` or `127.0.0.1`.
2. Advertise response type `code`, grant types `authorization_code` and `refresh_token`, and the PKCE method `S256`. PKCE ties the authorization code to the login attempt. Register `https://hub.example.com/auth/callback`. The Hub uses `client_secret_basic` if offered or if the methods are omitted. Otherwise it uses `client_secret_post`.
3. Accept `openid profile email`. If you advertise `offline_access`, the Hub also requests it with `prompt=consent`. Return a refresh token at login even if you do not advertise that scope.
4. Return a signed ID token with a stable `sub` (account ID). The Hub selects the first advertised algorithm in this order: `RS256`, `ES256`, `PS256`, `RS384`, `RS512`, `ES384`, `ES512`, `PS384`, `PS512`, `EdDSA`. Sign for this client with the selected algorithm.
5. Supply `email` and boolean `email_verified`. Only `true` counts, not the string `"true"`. If either field is missing, the Hub can use `userinfo_endpoint` for the same subject and matching email. Provide a verified and current email.
6. For `max_age=0`, ask for a fresh sign-in and return `auth_time` as whole seconds since the Unix epoch. See [clock limits](../reference/limits.md#login).
7. Refuse refresh for a disabled account with HTTP `400` and `{"error":"invalid_grant"}`. The Hub ends the login. A changed `sub` in a renewed ID token also ends it. For an outage return `5xx` so the Hub can retry. If you rotate refresh tokens, return the replacement.
8. Optionally publish `end_session_endpoint` and allow `https://hub.example.com` as the return address after logout. Without it the Hub ends its own session and returns to the Hub.

## Set up the Hub

```bash
docker compose exec hub hub setup --url https://hub.example.com \
  --email owner@example.com --provider oidc --client-id hub \
  --issuer-url https://login.example.com \
  --invitation-url https://login.example.com/invitations
```

Omit `--invitation-url` if you do not send invitations. Enter the client secret at the prompt. Setup checks discovery and sends a made-up authorization code. After authenticating the client, return HTTP `400` with `invalid_grant` for this code. Setup does not prove that a real login returns all required fields.

## Optional invitation endpoint

Use an address you trust with the client secret. The Hub sends HTTP Basic authentication with the Base64 encoding of `clientId:clientSecret`. Example for the address above:

```http
POST /invitations HTTP/1.1
Host: login.example.com
Authorization: Basic <encoded credentials>
Content-Type: application/json

{"email":"person@example.com","loginUrl":"https://hub.example.com/auth/login"}
```

| Backend answer | Hub result |
| --- | --- |
| Any `2xx` | `sent`. The Hub ignores the body |
| Any `4xx` | `422 invitation_refused` |
| Redirect, `5xx`, timeout or network failure | `503 integration_unavailable`. The Hub does not follow redirects |
| No endpoint configured | `link_only` with `loginUrl`. Share it yourself |

The Hub saves a person before sending the request. See [user responses](../reference/rest-api.md#users-and-mcp-tool-groups) for failures on creation and retry.

## Test the connection

1. [Connect Cloudflare](cloudflare.md). Open `https://hub.example.com/auth/login` as the owner. Check the role at `https://hub.example.com/api/v1/session` in the same browser.
2. Try an unverified test account. It must not open a listed user's console session. Check that a fresh sign-in returns a recent `auth_time`.
3. [Add a test user](../guides/share-with-people.md). Check the email or login link. Test refusal and retry if you have an endpoint.
4. [Connect an app](../guides/connect-ai-apps.md). Check consent and renewal. Test an outage and recovery, then disable the test account. Allow for the [login check intervals](../reference/limits.md#login).
5. Log out of the console. Check that the old session no longer works and the browser can return to the Hub.
