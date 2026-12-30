# Configure Keycloak

Create one OpenID Connect client for the Hub, not one per MCP. These steps use Keycloak 26. A realm is the set of accounts and clients that you manage together.

## Create the client

1. In the Keycloak admin console, select the realm that holds your users. Open **Clients**, then **Create client**. Select **OpenID Connect**. Enter a client ID, for example `hub`.
2. Turn on **Client authentication** and **Standard flow**. This lets the Hub exchange a short-lived code for tokens with its client secret.
3. Set **Valid redirect URIs** to `https://hub.example.com/auth/callback`. Set **Valid post logout redirect URIs** to `https://hub.example.com`. Replace the hostname with yours. Save the client.
4. In the advanced client settings, choose **S256** for the PKCE code challenge method. PKCE ties the code to the request that started the login. Save the change.
5. Allow the `profile`, `email` and `offline_access` client scopes. The Hub requests `offline_access` when advertised. This lets it check the login after the browser session at Keycloak ends. Make sure the account can use that scope.
6. Check that the owner has a verified and current email. Copy the client secret from **Credentials**. The Hub needs no admin role. It checks logins, not user accounts through the admin API.

## Set up the Hub

1. Use the realm issuer, not the admin console address. Configure the callback **before** setup. The Hub tests Standard flow with `prompt=none` and checks the redirect.

   ```bash
   docker compose exec hub hub setup --url https://hub.example.com \
     --email owner@example.com --provider keycloak --client-id hub \
     --issuer-url https://login.example.com/realms/home
   ```

2. Enter the client secret when asked. [Connect Cloudflare](cloudflare.md) if the Hub is not reachable yet.
3. Open `https://hub.example.com/auth/login` and sign in as the owner. The Hub asks Keycloak for a fresh sign-in with `max_age=0` and `prompt=login`. Check `https://hub.example.com/api/v1/session` in the same browser.
4. When you [add a person](../guides/share-with-people.md), make sure they have a realm account. Send them the login link the Hub shows. It does not create a Keycloak account or send email.
