# The Relay

The Relay is the private part of ExposeMCP. It runs on a machine that can reach your MCP servers, reads their configuration, and keeps one connection open to the Hub. It connects outward only, so it needs no open port.

## What the Relay does

- Reads `~/.exposemcp/mcp.json` and starts or connects every MCP in it.
- Checks each MCP every 15 seconds, and connects again after a failure.
- Tells the Hub which MCPs and tools are available.
- Runs the calls that the Hub sends, and returns the results.
- Keeps the MCP secrets.

## How the Relay runs

`npx @exposemcp/relay start` installs the Relay as a service of your user:

| System | Service | Starts |
| --- | --- | --- |
| macOS | launchd agent | At login |
| Linux | systemd user service | At boot |
| Other systems | None | Use `npx @exposemcp/relay run` in a terminal |

The Relay does not run in a container. It starts MCP programs directly, so programs such as `npx`, `uvx` and `docker` work as they do in your terminal.

> [!WARNING]
> **There is no isolation.** An MCP that starts as a program runs with your user rights. It can read your files and your keys, and also the secrets of other MCPs. Run only code that you trust, and pin the version of each package.

## Pairing

A new Relay and the Hub do not know each other. You connect them once with a pairing token:

1. `hub relays create home` shows a token that works once, for 15 minutes.
2. `npx @exposemcp/relay pair https://hub.example.com` asks for the token.
3. The Relay creates its own key pair and sends its public key. The Hub answers with its public key.

After this, both sides prove their identity with their keys at every connection. The token is not needed again. See [Relay connection](../internals/relay-connection.md) for the details.

One Hub can have several Relays, for example one at home and one at work. Each Relay belongs to one Hub.

## Management level

The management level decides what the Hub may change in the MCPs of this Relay. You set it only on the machine of the Relay. The Hub can never change it.

| Level | The Hub can manage | If somebody controls your Hub |
| --- | --- | --- |
| `off` (default) | Nothing | They can call the exposed MCPs |
| `url` | MCPs with an address | They can also make the Relay connect to addresses in its network |
| `all` | Also MCPs that start as a program | **They can run programs as your user, and read all your files and secrets on this machine** |

```bash
npx @exposemcp/relay management url
```

Pairing again sets the level to `off`. Restoring a backup never raises it.

## What happens when something is offline

| Situation | Result |
| --- | --- |
| The connection to the Hub is lost | Open calls end. They are not repeated, because the tool may already have run |
| One MCP stops | Only this MCP is offline. The Relay tries again after 1 second, and then up to every 30 seconds |
| `mcp.json` has an error | The running MCPs continue. The log explains the error |
| The Relay stops | The Hub shows its MCPs as offline, and calls get the error `relay_offline` |

## Files of the Relay

The Relay keeps its data in `~/.exposemcp`:

| File | Contains |
| --- | --- |
| `mcp.json` | Your MCPs |
| `.env` | Secrets for references such as `${GRAFANA_TOKEN}`. You create it |
| `relay.json` | The pairing, with the private key of the Relay |
| `hub-mcps.json` | Which MCPs came from the Hub, and their secrets |
| `relay.mjs` | The copy of the program that the service runs |
| `logs/` | Log files of the last 7 days |

> [!WARNING]
> Do not delete `hub-mcps.json` while `mcp.json` still has MCPs from the Hub. Without it, MCPs that use a name such as `${TOKEN}` do not start.
