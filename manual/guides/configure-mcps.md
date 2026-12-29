# Configure MCPs on the Relay

You define your MCPs in one file on the machine of the Relay: `~/.exposemcp/mcp.json`. The Relay reads a change within about 2 seconds and restarts only the MCPs that changed. You do not need to restart the Relay.

## Add an MCP that runs as a program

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

- `command` is one program. Put each argument separately into `args`.
- Write the version of the package, so an update never arrives without your decision.
- The program starts in your home folder and gets only a few variables, such as `PATH` and `HOME`. Everything else must be in `env`.

## Add an MCP that has an address

`~/.exposemcp/mcp.json`:

```json
{
  "mcpServers": {
    "grafana": {
      "url": "http://127.0.0.1:3000/mcp",
      "type": "http",
      "headers": { "Authorization": "Bearer ${GRAFANA_TOKEN}" }
    }
  }
}
```

Use `"type": "sse"` only for an older server without Streamable HTTP. The address can be local or in your private network. The Relay must be able to reach it.

## Pass a secret

Do not write a secret into `mcp.json`. Use a reference and keep the value in a second file.

### 1. Save the value

Write it into `~/.exposemcp/.env`:

`~/.exposemcp/.env`:

```bash
GRAFANA_TOKEN=replace-with-your-token
```

### 2. Protect both files

```bash
chmod 600 ~/.exposemcp/.env ~/.exposemcp/mcp.json
```

### 3. Use the reference

Write `${GRAFANA_TOKEN}` in `mcp.json`. References work in `url`, in the values of `headers`, in `args` and in the values of `env`. They do not work in `command`.

If a variable is missing, only this MCP does not start. The log names the variable.

A program gets only the values in its own entry. To pass a secret to a program, add it to `env`:

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "example-mcp-server@1.2.3"],
      "env": { "API_TOKEN": "${EXAMPLE_API_TOKEN}" }
    }
  }
}
```

> [!WARNING]
> This is not isolation. The program runs as your user, so it can still read the `.env` file. Run only MCPs that you trust.

## Check the result

On the Hub, look at the status and the tools:

```bash
hub mcps list
hub tools list grafana
```

A new MCP shows as `hidden`. When it is online, expose it:

```bash
hub mcps expose grafana
```

If the MCP stays offline, see [Troubleshooting](troubleshoot.md#an-mcp-stays-offline).

## Next steps

- Look up every field and rule in the [mcp.json reference](../reference/mcp-json.md).
- Let the Hub do these changes: [Manage MCPs from the Hub](manage-from-hub.md).
