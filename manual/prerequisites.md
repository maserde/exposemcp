# Prerequisites

Have these ready before you start the [quickstart](quickstart.md).

## Machines

| Part | Needs |
| --- | --- |
| Hub host | Docker with Compose, and at least 1 GB of free memory. A backup export or restore needs about 400 MB of free memory for a short time |
| Relay host | Node.js 24 or later, and network access to your MCP servers. It does not need Docker. macOS and Linux can run the Relay as a service |

The Hub and the Relay can run on the same machine or on different ones.

The example MCP in the quickstart also needs [uv](https://docs.astral.sh/uv/) on the Relay host.

## Accounts

| Account | What you need from it |
| --- | --- |
| Cloudflare | A domain that Cloudflare manages, and permission to create an API token |
| Login provider | WorkOS AuthKit, Keycloak or your own OpenID Connect backend, with credentials for the Hub |
| Owner | An account at that provider with a verified and current email |

See [Choose a login provider](configuration/login-providers.md) and [Configure Cloudflare](configuration/cloudflare.md) for the values and permissions.

The Hub address must be a subdomain of your domain, such as `hub.example.com`.

## AI app

The app must support remote MCP servers over **Streamable HTTP** and login with **OAuth**. An app without OAuth can use an [API key](guides/api-keys.md) if it can send its own `Authorization` header.
