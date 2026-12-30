# How ExposeMCP works

ExposeMCP splits the work between a public part and a private part. The Hub decides **who may use what**. The Relay knows **how to reach each MCP**. This split keeps your MCP servers and their secrets on your own machine.

## The parts

| Part | Where it runs | What it is responsible for |
| --- | --- | --- |
| [Hub](concepts/hub.md) | In Docker, reachable through a Cloudflare Tunnel | Login, access rules, public addresses, activity and audit log |
| [Relay](concepts/relay.md) | As a normal program next to your MCP servers | MCP configuration, MCP secrets, starting and calling MCPs |
| [MCP](concepts/mcps-and-tools.md) | On or near the machine of the Relay | The tools themselves |
| Client | Anywhere on the internet | An app, such as Claude, or a script that calls tools |

Three outside services take part:

- **Cloudflare** gives the Hub its public address and ends the HTTPS connection.
- A [login provider](configuration/login-providers.md) checks who signs in. The Hub asks for consent and issues app tokens.
- **Loki** is optional. It collects the logs of the Hub.

## One tool call, step by step

```mermaid
sequenceDiagram
    participant A as AI app
    participant H as Hub
    participant R as Relay
    participant M as MCP
    R->>H: Opens a WebSocket and keeps it open
    A->>H: Tool call with an access token
    Note over H: Finds the MCP by its hostname
    Note over H: Checks the token, the client and the tool
    H->>R: Call, over the open WebSocket
    R->>M: Tool call
    M-->>R: Result
    R-->>H: Result
    H-->>A: Result as a stream
    Note over H: Saves who called which tool, not the result
```

1. The Relay connects **out** to the Hub. Your private network needs no open port.
2. Every exposed MCP has its own hostname, such as `mcp-time.example.com`. The Hub finds the MCP by this name. A group link has its own hostname too.
3. The Hub checks the credential and the access rules at every request. A change of access counts from the next request.
4. The Hub sends the call to the right Relay. The Relay calls the MCP and sends back the result.
5. The Hub records the call. It never saves the result.

The page [Tool call flow](internals/tool-call-flow.md) describes the same path with all checks and errors.

## How access is decided

Three things must be true before a tool runs:

1. **The MCP is exposed.** A new MCP is private until the owner exposes it.
2. **The credential is valid.** An AI app uses a Hub token for this MCP. A script uses an API key.
3. **The tool is allowed** for this client, person or key.

A blocked tool gives the same answer as a tool that does not exist. The [access control](concepts/access-control.md) page explains the rules.

## Where data is kept

| Data | Hub | Relay |
| --- | --- | --- |
| Users, clients, API keys and MCP tool groups | Yes | No |
| Names and descriptions of tools | Yes | Only in memory |
| MCP configuration, such as commands and addresses | No | Yes |
| MCP secrets | No | Yes |
| Tool results | Never saved | Never saved |
| Tool inputs | Only if enabled for that MCP by the owner or a delegate with `mcps.manage` | Never saved |

## Terms

The [glossary](glossary.md) explains the words that this documentation uses.
