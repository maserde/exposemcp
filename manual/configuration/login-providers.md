# Choose a login provider

One login provider checks who signs in to the console and AI apps. The Hub never sees the person's password. The Hub registers apps, asks for consent, issues tokens for one address at a time and decides which tools each app may use. Scripts with API keys do not depend on the login provider.

| Provider | Who runs it | Setup work | Invitations |
| --- | --- | --- | --- |
| [WorkOS](workos.md) | WorkOS | Configure AuthKit and its redirects | WorkOS sends email |
| [Keycloak](keycloak.md) | You or your Keycloak operator | Create a client in a realm | You share a login link |
| [Your own OpenID Connect backend](own-oidc-backend.md) | Your team | Check the protocol and test account changes | Your endpoint sends email, or you share a link |

Choose WorkOS if you want hosted login and email invitations. Choose Keycloak if you already manage accounts there. Use your own backend if it meets the OpenID Connect (OIDC) requirements. OAuth alone does not prove who signed in.

## Change the login provider or its address

Use `hub login-provider change` on the Hub host, not `hub setup`. To replace only a secret at the same provider and address, use [the integration commands](../reference/hub-cli.md#setup-and-integrations).

> [!WARNING]
> The Hub trusts a verified and current email. A provider that confirms an email without checking it can give someone else the owner's access. Check the owner and user addresses before you switch.

The change ends all console sessions and OAuth grants. It deletes all client apps with their access, limits and blocks, also remembered apps. MCPs, listed people, roles, MCP tool groups, direct user access and API keys stay. Only a backup can restore the old state.

1. [Export the Hub](../guides/backup-and-restore.md). Keep the export and password apart.
2. Prepare the destination client as described above. Keep the same public Hub address. Stop the Hub with `docker compose stop hub`.
3. Run the change command. This example switches to Keycloak. For another provider, use its [client options](../reference/hub-cli.md#setup-and-integrations).

   ```bash
   docker compose run --rm hub hub login-provider change \
     --provider keycloak --issuer-url https://login.example.com/realms/home \
     --client-id hub
   ```

4. Enter the secret. The Hub tests the settings before it asks for confirmation. Check both addresses. Type the exact Hub hostname, such as `hub.example.com`, without `https://`. A failed test or a different answer leaves the settings unchanged.
5. Run `docker compose up -d --no-build`. Sign in at `https://hub.example.com/auth/login`. Everyone must sign in again. Each AI app must connect again, and the person must click **Allow** on the [consent page](../concepts/access-control.md#connect-an-app).
