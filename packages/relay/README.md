# ExposeMCP Relay

The Relay runs next to your private MCP servers and connects them to an [ExposeMCP Hub](https://github.com/maserde/exposemcp#readme). It needs a running Hub, Node.js 24 or later, and any tools your MCP servers use. The Relay itself does not need Docker.

## Pair and start

Ask the Hub owner for the Hub URL and a one-time pairing token. Read the risks shown during pairing, then enter the token when asked.

```sh
npx @exposemcp/relay pair https://hub.example.com
```

Save your servers in `~/.exposemcp/mcp.json`. For example, if you already have a local Streamable HTTP MCP server:

```json
{
  "mcpServers": {
    "my-tools": { "url": "http://127.0.0.1:3000/mcp", "type": "http" }
  }
}
```

For a local program, use `command` and optional `args` and `env` instead of `url`. For a complete time server example, see the [Hub setup guide](https://github.com/maserde/exposemcp#from-zero-to-a-tool-call).

```sh
npx @exposemcp/relay start
```

`start` runs the Relay now and at login on macOS or at boot on Linux. The Hub owner must expose the MCP and approve the app before it can call a tool.

## Commands

Run these after `npx @exposemcp/relay`:

| Command                                       | What it does                                                      |
| --------------------------------------------- | ----------------------------------------------------------------- |
| `--help`                                      | Show all commands and file locations.                             |
| `status`                                      | Show the service state and paired Hub.                            |
| `management [off\|url\|all]`                  | Show or change what the Hub may change in your MCPs.              |
| `run`                                         | Run in the current terminal instead of as a service.              |
| `stop`                                        | Stop the service and disable automatic start.                     |
| `logs --request REQUEST_ID`                   | Show log lines for one request.                                   |
| `backup export relay-backup.age`              | Export encrypted settings and keys.                               |
| `backup restore relay-backup.age [--replace]` | Restore an export. Use `--replace` only to replace existing data. |
| `identity rotate`                             | Change the Relay key without pairing again.                       |

## Let the Hub manage your MCPs

By default, the Hub cannot change `mcp.json`. `management url` lets the Hub manage MCPs with an address. `management all` also lets it start programs: **whoever controls the Hub can then run programs as your user and read all your files and secrets.** The Hub can never change this level itself. See [Manage MCPs from the Hub](https://github.com/maserde/exposemcp#manage-mcps-from-the-hub).

Secrets from the Hub are in `~/.exposemcp/hub-mcps.json`. **Do not delete this file while `mcp.json` still has MCPs from the Hub.** It shows the Relay which MCPs came from the Hub. If it is missing, MCPs that use a name such as `${TOKEN}` do not start, and the log says how to repair it.

`backup restore` never raises the management level. If the backup had a higher level, the command tells you how to set it again.

## Update

To update, run `npx @exposemcp/relay@latest start`. Run `start` again if you replace the Node.js installation the service uses.

**No isolation:** command MCPs run with your user rights. A terminal MCP gives anyone with access full control as your user. Avoid exposing it, and only run MCP code you trust. See [security guidance](https://github.com/maserde/exposemcp#security).
