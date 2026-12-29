# Quickstart: from zero to a tool call

This guide sets up a Hub and a Relay, and connects an AI app to a small time server. The time server needs no credentials, so it is a safe first test.

## Before you start

Check the [prerequisites](prerequisites.md). This example uses WorkOS. If you use [Keycloak](configuration/keycloak.md) or [your own OIDC backend](configuration/own-oidc-backend.md), use that page for step 2, then continue with the tunnel.

> [!NOTE]
> In `docker compose exec hub hub`, the first `hub` is the container and the second one is the command. Run all Compose commands from the folder that contains `compose.yml`.

## Set up ExposeMCP

### 1. Start the Hub

On the Hub host, download only `compose.yml` into an empty folder. You do not need to clone the repository.

```bash
curl -fL -o compose.yml https://github.com/maserde/exposemcp/releases/download/v0.6.0/compose.yml
docker compose up -d --no-build
```

### 2. Set up the login

Replace the addresses, the email and the client ID with your own. The command asks for the WorkOS API key and does not show it.

```bash
docker compose exec hub hub setup --url https://hub.example.com \
  --email owner@example.com --client-id client_example \
  --authkit-url https://auth.example.com
```

Follow [Configure WorkOS](configuration/workos.md) for the sign-in method and the two redirect settings. App registration and MCP tokens belong to the Hub.

### 3. Set up the tunnel

Create an API token in Cloudflare with these permissions (details: [Configure Cloudflare](configuration/cloudflare.md)):

| Scope | Permission | Level |
| --- | --- | --- |
| Account | Cloudflare One Connector: cloudflared (older name: Cloudflare Tunnel) | Edit |
| Zone | DNS | Edit |
| Zone | Zone | Read |

Then save it in the Hub. The command asks for the token.

```bash
docker compose exec hub hub integrations set cloudflare
```

The Hub creates the tunnel and the DNS records itself.

### 4. Log in as the owner

Open `https://hub.example.com/auth/login` and sign in with the owner email from the setup. This first login connects your account with the Hub.

The start page can show "not found" because there are no console management pages yet. Open `https://hub.example.com/api/v1/session` in the same browser. Check that `role` is `owner`.

### 5. Pair the Relay

On the Hub host, create a Relay. The command shows a token that works once, for 15 minutes.

```bash
docker compose exec hub hub relays create home
```

On the Relay host, pair with your Hub. Read the warning, type `yes`, and enter the token.

```bash
npx @exposemcp/relay pair https://hub.example.com
```

### 6. Add an MCP

On the Relay host, save this file as `~/.exposemcp/mcp.json`:

`~/.exposemcp/mcp.json`:

```json
{
  "mcpServers": {
    "time": {
      "command": "uvx",
      "args": ["--with", "mcp<2", "mcp-server-time==2025.8.4"]
    }
  }
}
```

The time server needs `mcp<2` because version 2 removed `McpError`.

Then start the Relay. It also starts by itself later: at login on macOS, and at boot on Linux.

```bash
npx @exposemcp/relay start
```

### 7. Expose the MCP

On the Hub host, wait until `time` is online. The first start can take some minutes, because `uvx` downloads the package. Then expose it.

```bash
docker compose exec hub hub mcps list
docker compose exec hub hub mcps expose time
```

The second command prints the public address of the MCP, such as `https://mcp-time.example.com/mcp`.

### 8. Connect your AI app

Add this address as a remote MCP server in an app that supports Streamable HTTP and OAuth. Sign in with the owner account. On the Hub consent page, check the app, redirect address and MCP before you allow the connection.

The app now waits for your approval. List the requests, check the app and its redirect addresses, and approve it.

```bash
docker compose exec hub hub clients list
docker compose exec hub hub clients approve CLIENT_ID
```

If the app stopped waiting, connect it again.

## Check that it works

Ask the app to report the current time in UTC with the `time` MCP. Then look at the call in the Hub:

```bash
docker compose exec hub hub activity list
```

The list shows the time, the client, the MCP, the tool and the result.

## Optional: a shorter command

To type only `hub`, add this alias to your shell profile, with the full path of your `compose.yml`:

```bash
alias hub='docker compose -f /path/to/compose.yml exec hub hub'
```

The other pages of this documentation write `hub ...` for Hub commands. The alias needs a running Hub, so [restoring a backup](guides/backup-and-restore.md) uses the full `docker compose run` command.

## Next steps

- [Configure MCPs](guides/configure-mcps.md): Add your own MCP servers and their secrets.

- [Security model](concepts/security-model.md): Read this before you expose a tool that can change something.
