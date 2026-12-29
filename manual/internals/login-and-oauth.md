# Login and OAuth for AI apps

The [login provider](../configuration/login-providers.md) checks the person. The Hub issues tokens to AI apps and keeps console sessions separately. A console cookie cannot call an MCP. An MCP token cannot open the console API.

## Login of an AI app

```mermaid
sequenceDiagram
    participant A as AI app
    participant M as Hub at the MCP address
    participant H as Hub at its own address
    participant P as Login provider
    A->>M: Request without a token
    M-->>A: 401 and resource metadata address
    A->>M: GET /.well-known/oauth-protected-resource/mcp
    M-->>A: MCP address and Hub issuer
    A->>H: Start authorization for one MCP with PKCE
    H->>P: Send the browser to sign in
    P-->>H: Return the browser to /auth/callback
    H->>H: Check the login and ask for consent
    H-->>A: Authorization code if allowed
    A->>H: Exchange code with the PKCE verifier
    H-->>A: Access token and, if enabled, refresh token
    A->>M: Present access token
    M->>M: Check grant, client and tool access
```

1. The app discovers the [Hub OAuth endpoints](../reference/rest-api.md#routes-outside-of-apiv1). It uses Dynamic Client Registration to get an ID, or a Client ID Metadata Document, a public HTTPS address that describes the app. The Hub rejects private metadata destinations. Plain HTTP redirects are only for loopback addresses on the person's machine.
2. The app supplies the exact exposed MCP URL as `resource`. The Hub adds the `mcp` scope even when the app omits the scope. PKCE ties the code to the app that started the request. Device code login is not available.
3. Each authorization goes through login and consent. The provider may reuse a browser login. The Hub shows the app name, redirect address and MCP. Cancelling gives the app no grant.
4. The Hub issues a signed access token for one MCP. An app that allows the `refresh_token` grant also gets a refresh token. Consent does not replace [approval or tool access](../concepts/access-control.md).

## Renewal

The app sends its Hub refresh token to the Hub. The Hub checks the grant and the provider login, subject to the [short check cache](../reference/limits.md#login). The provider refresh token stays between the Hub and the provider.

- Success: use the replacement Hub refresh token for the next renewal.
- Refusal: the Hub ends the grant. Its access tokens stop working. Sign in again.
- Provider outage: renewal fails but the grant stays. Retry with the same refresh token when the provider returns.

## Login to the Hub

1. `GET /auth/login` asks the provider for a fresh sign-in. The encrypted `__Host-hub_login` cookie ties the answer to this browser.
2. `GET /auth/callback` checks the answer. Only the owner and listed users can open a console session. The first owner sign-in needs a verified and current email matching setup. The Hub then recognizes the owner by provider account ID.
3. The browser receives `__Host-hub_session`, a signed session ID. Both cookies use `Secure`, `HttpOnly` and `SameSite=Lax`. The Hub keeps the session in its database and checks the person's access on requests.
4. `GET /api/v1/session` returns the session. When a provider check is due, refusal ends the session. An outage returns `503` but keeps the session for a retry.
5. `DELETE /api/v1/session` deletes the local session first. Follow the returned `logoutUrl` to complete logout. If the provider offers no logout address or the Hub cannot build it, the URL leads back to the Hub.

### Protection of changes

Changes require the Hub's origin. Sensitive changes also need a [recent sign-in](../reference/limits.md#login). A background login check is not a fresh sign-in. Repeating `hub setup` replaces the cookie signing secret and resets the owner account link.

## Disconnect

A listed user can disconnect an app with `DELETE /api/v1/me/clients/{id}`. The Hub ends the grants for that person's app registrations and records the disconnect time in one transaction. No provider call is needed to revoke them. A new login can reconnect the app but cannot undo a block by the owner.
