# Configure WorkOS

WorkOS AuthKit does every login: the owner, the users and the AI apps. The Hub needs three values from WorkOS, and some settings that only you can change in the WorkOS dashboard.

## Values that the Hub needs

| Value | Option | Rule |
| --- | --- | --- |
| Client ID | `--client-id` | Starts with `client_` |
| AuthKit address | `--authkit-url` | Starts with `https://`. A path is removed. It must be exactly the address that AuthKit reports as its issuer |
| API key | None. The command asks for it | Not shown while you type. The Hub saves it encrypted |

## Settings in the WorkOS dashboard

`hub setup` prints steps 1 to 3 with your own addresses. Step 4 is not in that checklist.

1. **Authentication:** turn on Google.
2. **Connect, Configuration:** turn on "Client ID Metadata Document" and "Dynamic Client Registration". AI apps use them to register. See [below](#how-ai-apps-register-cimd-and-dcr).
3. **Applications, your application, Redirects:** set the "Initiate login URI" to `https://hub.example.com/auth/login`, and the default redirect URI to `https://hub.example.com/auth/callback`. Without the first one, invitation links do not work.
4. **Connect, Configuration, MCP resource indicators:** add `https://mcp-*.example.com/mcp`, with your own domain. See [below](#mcp-resource-indicator).

If you share MCPs with other people, also turn off sign-up in WorkOS. The Hub sends the invitations.

## MCP resource indicator

WorkOS gives a login token for an MCP only if it knows the address of the MCP. One entry with a wildcard, `https://mcp-*.example.com/mcp`, covers the default address of every MCP.

- The domain is the Hub address without its first part. For `hub.example.com`, it is `example.com`.
- Your WorkOS environment must allow wildcards. If it does not, you do not need to do anything: the Hub adds the address of each exposed MCP itself.
- An MCP with another `--hostname` is not covered by the wildcard. The Hub adds its address itself.
- The Hub never changes or deletes your entry. `hub addresses list` shows the addresses that it covers as `external`.

## How AI apps register: CIMD and DCR

An AI app must register at WorkOS before a person can log in with it. You do not create these clients yourself, and there is nothing to configure for one app. You only turn the two methods on or off under **Connect, Configuration**. A change counts for your whole WorkOS environment.

| | Client ID Metadata Document (CIMD) | Dynamic Client Registration (DCR) |
| --- | --- | --- |
| How it works | The client ID is an HTTPS address that describes the app | The app asks WorkOS for a new client ID |
| Result | One entry for each app | One entry for each registration, so the same app can appear many times |
| Turn it on | Yes. It is off by default | Only if one of your apps does not support CIMD. The `hub setup` checklist turns both on |

- Keep the default scopes: `openid`, `profile`, `email` and `offline_access`. The Hub needs no other scopes or permissions.
- WorkOS can warn on its consent screen that an app is not verified.
- Registration gives no access. The Hub still asks you to [approve the app](../guides/connect-ai-apps.md).
- An app that uses DCR can register again and then needs a new approval. Use [`--remember-app`](../guides/connect-ai-apps.md#apps-that-ask-again-every-time).
- You find the registered apps in WorkOS under **Connect, Applications**. Delete old ones there from time to time. The Hub searches the newest 1000 to show the name and redirect addresses of a new app.
- If you turn DCR off, apps that registered before keep their login. New registrations with it fail.

More in the [WorkOS documentation for MCP](https://workos.com/docs/authkit/mcp).

## Save the values

The first time, use `hub setup`. It saves the WorkOS values together with the address of the Hub and the owner:

```bash
docker compose exec hub hub setup --url https://hub.example.com \
  --email owner@example.com --client-id client_example \
  --authkit-url https://auth.example.com
```

To change only the WorkOS values later:

```bash
docker compose exec hub hub integrations set workos \
  --client-id client_example --authkit-url https://auth.example.com
```

Running `hub setup` again also ends all open logins, and the owner must log in again.

## What the Hub tests

Before it saves, the Hub:

1. Reads `<AuthKit address>/.well-known/oauth-authorization-server`, and compares the issuer with your address.
2. Lists one user with your API key.

**The test does not check the client ID, or the dashboard settings.** A wrong one shows only at the first login.

## What the Hub creates at WorkOS

The Hub registers its login callback, and the address of each exposed MCP (`https://<hostname>/mcp`) that your wildcard does not cover. This happens when you save the Cloudflare token, expose an MCP, or run `hub addresses repair`. See [Public addresses](../concepts/public-addresses.md).

## Problems

| Message | Solution |
| --- | --- |
| `WorkOS did not accept these settings: AuthKit says that its address is ...` | Use exactly the address in the message as `--authkit-url` |
| `WorkOS did not accept these settings: AuthKit answered with status ...` | Check the AuthKit address |
| `WorkOS did not accept these settings: ...` with another reason | Check the API key |
| `WorkOS is not set up yet` | Run `hub setup` |
| `WorkOS cannot be reached at the moment` | Try again. `docker compose logs hub` shows the cause |
