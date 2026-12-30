# Configure WorkOS

WorkOS AuthKit checks the person's login and sends invitations. The Hub handles Dynamic Client Registration and Client ID Metadata Documents. You do not need to enable either at WorkOS or add MCP addresses there.

## Settings in the WorkOS dashboard

1. Enable a sign-in method for your users. Google is one example. The Hub requests AuthKit, not a specific Google account.
2. Under **Applications**, open your application's **Redirects**. Set **Initiate login URI** to `https://hub.example.com/auth/login` so invitations start a login at the Hub.
3. Set the default redirect URI to `https://hub.example.com/auth/callback`. Use your Hub hostname in both addresses. The Hub can also manage this callback as a [public address](../concepts/public-addresses.md).
4. Check that the owner can sign in with a verified and current email. If access is by invitation, restrict sign-up in WorkOS.

## Save the values

WorkOS is the default for `hub setup`. Use the client ID that starts with `client_` and the HTTPS address of your AuthKit issuer.

```bash
docker compose exec hub hub setup --url https://hub.example.com \
  --email owner@example.com --client-id client_example \
  --authkit-url https://auth.example.com
```

Enter the WorkOS API key when asked. The Hub saves it encrypted. [Connect Cloudflare](cloudflare.md), then open `https://hub.example.com/auth/login` as the owner.

To replace the credentials for the same AuthKit address, run:

```bash
docker compose exec hub hub integrations set workos \
  --client-id client_example --authkit-url https://auth.example.com
```

For a different issuer, [change the login provider](login-providers.md#change-the-login-provider-or-its-address).

## What the Hub tests

The Hub reads `/.well-known/oauth-authorization-server` at the AuthKit address. It checks the issuer and looks for `jwks_uri`. It also asks for one user with the API key. This does not test the redirects or prove that the client ID works for login.

## Problems

- **Issuer mismatch:** use the exact AuthKit address in the message.
- **Invitation opens a failed callback:** check the initiate login URI as well as the default redirect URI.
- **Settings accepted but login fails:** check the client ID, sign-in method and callback in the same WorkOS environment. See [Troubleshooting](../guides/troubleshoot.md#a-login-fails).
