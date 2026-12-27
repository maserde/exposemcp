# Login and OAuth for AI apps

ExposeMCP uses WorkOS AuthKit for every login. There are two separate logins: an AI app logs in to **one MCP**, and a browser logs in to **the Hub**. The Hub never sees a password.

## Login of an AI app

```mermaid
sequenceDiagram
    participant A as AI app
    participant H as Hub (address of the MCP)
    participant W as WorkOS AuthKit
    A->>H: Request without a token
    H-->>A: 401 with the address of the resource metadata
    A->>H: GET /.well-known/oauth-protected-resource/mcp
    H-->>A: AuthKit is the authorization server
    A->>W: Register, or present a client ID document
    A->>W: The person logs in
    W-->>A: Access token for this MCP address
    A->>H: Request with the token
    H-->>A: Answer, or 403 while the app waits for approval
```

- The token is valid only for the address of this one MCP. WorkOS knows the address because the Hub registered it when you exposed the MCP.
- An app introduces itself with a Client ID Metadata Document or with Dynamic Client Registration. You turn on both in the WorkOS dashboard.
- The Hub also serves `/.well-known/oauth-authorization-server` for older apps that ask the MCP server itself.
- The requested scopes are `openid`, `profile`, `email` and `offline_access`.

**A successful login gives no access.** It only proves who the person is. The [access rules](../concepts/access-control.md) decide the rest.

## Login to the Hub

| Route | Purpose |
| --- | --- |
| `GET /auth/login` | Starts the login at AuthKit, with PKCE |
| `GET /auth/callback` | Checks the answer and creates the session |
| `GET /api/v1/session` | Shows the current session |
| `DELETE /api/v1/session` | Logs out |

The login must finish within 10 minutes. It must end in the same browser in which it started.

### Who can log in

1. **The owner.** At the first login, the verified email must match the email from `hub setup`. The Hub then saves the WorkOS user ID and uses only this ID.
2. **A user on the list.** The verified email must match the list. The first login connects the entry with this one account. The person must have signed in after the entry was created, so an old session cannot claim a new entry.

Everybody else gets one general message. The exact reason is only in the log.

### Cookies

| Cookie | Content | Protection |
| --- | --- | --- |
| `__Host-hub_session` | The encrypted WorkOS session | Secure, HttpOnly, SameSite=Lax |
| `__Host-hub_login` | The state of a running login | The same, 10 minutes |

The Hub encrypts the session with its own session password. Running `hub setup` again creates a new password, and all open sessions end.

### Protection of changes

- **Origin check:** every request that changes something must come from the address of the Hub. Otherwise the answer is `403` with `wrong_origin`.
- **Fresh login:** sensitive changes need a login of the last 10 minutes. Otherwise the answer has the code `fresh_login_needed`.
- **API keys do not work here.** The REST API accepts only the session cookie.

## Disconnect

A user can disconnect their own app with `DELETE /api/v1/me/clients/{id}`. The Hub deletes the authorization at WorkOS, saves the time and refuses every older token. A new login connects the app again. This is different from a block by the owner, which a new login cannot remove.
