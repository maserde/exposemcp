# Configure WorkOS

WorkOS AuthKit does every login: the owner, the users and the AI apps. The Hub needs three values from WorkOS, and some settings that only you can change in the WorkOS dashboard.

## Values that the Hub needs

| Value | Option | Rule |
| --- | --- | --- |
| Client ID | `--client-id` | Starts with `client_` |
| AuthKit address | `--authkit-url` | Starts with `https://`. A path is removed. It must be exactly the address that AuthKit reports as its issuer |
| API key | None. The command asks for it | Not shown while you type. The Hub saves it encrypted |

## Settings in the WorkOS dashboard

The Hub cannot change these. `hub setup` prints this checklist with your own addresses.

1. **Authentication:** turn on Google.
2. **Connect, Configuration:** turn on "Client ID Metadata Document" and "Dynamic Client Registration". AI apps use them to introduce themselves.
3. **Applications, your application, Redirects:** set the "Initiate login URI" to `https://hub.example.com/auth/login`, and the default redirect URI to `https://hub.example.com/auth/callback`. Without the first one, invitation links do not work.

If you share MCPs with other people, also turn off sign-up in WorkOS. The Hub sends the invitations.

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

The Hub registers its login callback, and the address of each exposed MCP (`https://<hostname>/mcp`). This happens when you save the Cloudflare token, expose an MCP, or run `hub addresses repair`. See [Public addresses](../concepts/public-addresses.md).

## Problems

| Message | Solution |
| --- | --- |
| `WorkOS did not accept these settings: AuthKit says that its address is ...` | Use exactly the address in the message as `--authkit-url` |
| `WorkOS did not accept these settings: AuthKit answered with status ...` | Check the AuthKit address |
| `WorkOS did not accept these settings: ...` with another reason | Check the API key |
| `WorkOS is not set up yet` | Run `hub setup` |
| `WorkOS cannot be reached at the moment` | Try again. `docker compose logs hub` shows the cause |
