# ExposeMCP documentation

ExposeMCP is a self-hosted gateway for private MCP servers. An AI app on the internet can use a tool that runs on your own machine, and the MCP server itself never gets a public address. You run both parts: a public **Hub** that handles login and access, and a private **Relay** that starts and reaches your MCP servers.

```mermaid
flowchart LR
    A[AI app] --> C[Cloudflare Tunnel]
    C --> H[Hub]
    H <--> R[Relay]
    R --> M1[MCP started as a program]
    R --> M2[MCP with an address]
```

> [!NOTE]
> ExposeMCP is an early 0.x release. The setup and the interfaces can change between versions. This documentation describes version `0.8.0`.

## All pages

**Start**

- [Prerequisites](prerequisites.md)
- [Quickstart](quickstart.md)
- [How it works](how-it-works.md)
- [Glossary](glossary.md)

**Configuration**

- [Choose a login provider](configuration/login-providers.md)
- [Configure WorkOS](configuration/workos.md)
- [Configure Keycloak](configuration/keycloak.md)
- [Configure your own OIDC backend](configuration/own-oidc-backend.md)
- [Configure Cloudflare](configuration/cloudflare.md)

**Concepts**

- [The Hub](concepts/hub.md)
- [The Relay](concepts/relay.md)
- [MCPs and tools](concepts/mcps-and-tools.md)
- [Access control](concepts/access-control.md)
- [Credentials and what they do](concepts/credentials.md)
- [Public addresses](concepts/public-addresses.md)
- [Security model and known risks](concepts/security-model.md)

**Guides**

- [Configure MCPs on the Relay](guides/configure-mcps.md)
- [Manage MCPs from the Hub](guides/manage-from-hub.md)
- [Connect AI apps](guides/connect-ai-apps.md)
- [Share MCPs with other people](guides/share-with-people.md)
- [Use API keys for scripts](guides/api-keys.md)
- [Activity, logs and Loki](guides/activity-and-logs.md)
- [Back up and restore](guides/backup-and-restore.md)
- [Update the Hub and the Relay](guides/update.md)
- [Rotate keys and recover from a leak](guides/rotate-and-recover.md)
- [Troubleshooting](guides/troubleshoot.md)

**Technical reference**

- [Hub commands](reference/hub-cli.md)
- [Relay commands](reference/relay-cli.md)
- [mcp.json reference](reference/mcp-json.md)
- [Configuration reference](reference/configuration.md)
- [REST API of the Hub](reference/rest-api.md)
- [Error codes](reference/errors.md)
- [Limits and timeouts](reference/limits.md)

**Technical details**

- [Architecture and code structure](internals/architecture.md)
- [Tool call flow in detail](internals/tool-call-flow.md)
- [Relay connection and pairing](internals/relay-connection.md)
- [Login and OAuth for AI apps](internals/login-and-oauth.md)
- [Public address management](internals/public-address-management.md)
- [Managed MCP changes](internals/managed-mcp-changes.md)
- [Data, encryption and backups](internals/data-and-encryption.md)
- [Logging and audit records](internals/logging.md)

**Contributing**

- [Development setup](contributing/development.md)
- [Release process](contributing/releases.md)

## What you can do with it

| Task | Page |
| --- | --- |
| Give an AI app access to a private MCP | [Connect AI apps](guides/connect-ai-apps.md) |
| Share some tools with another person | [Share with people](guides/share-with-people.md) |
| Call a tool from a script | [Use API keys](guides/api-keys.md) |
| Add or change an MCP without a login on its machine | [Manage MCPs from the Hub](guides/manage-from-hub.md) |
| See who called which tool | [Activity and logs](guides/activity-and-logs.md) |
| Move the Hub to another machine | [Back up and restore](guides/backup-and-restore.md) |

## What you need

See [prerequisites](prerequisites.md).

## What is not included yet

The Hub has the login and the API for a **console**, its web interface. The owner and people with a custom role use it to see and change the Hub. Custom roles, backups and a new login provider have no pages yet. For those, use the [command line tool](reference/hub-cli.md) or the [REST API](reference/rest-api.md).
