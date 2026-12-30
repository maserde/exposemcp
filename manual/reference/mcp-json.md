# mcp.json reference

The Relay reads its MCPs from `~/.exposemcp/mcp.json`. The format is similar to the `mcpServers` format of many AI apps, but each entry accepts only the fields on this page.

`~/.exposemcp/mcp.json`:

```json
{
  "mcpServers": {
    "grafana": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": { "Authorization": "Bearer ${GRAFANA_TOKEN}" }
    },
    "time": {
      "command": "uvx",
      "args": ["--with", "mcp<2", "mcp-server-time==2025.8.4"],
      "env": { "TZ": "UTC" }
    }
  }
}
```

## Names

A name has 1 to 40 characters: lowercase letters, digits and hyphens. It starts and ends with a letter or digit. The name becomes a part of the public address, such as `mcp-grafana.example.com`.

## Address entry

**`url`** (string, required)

The HTTP or HTTPS address of the MCP. References are allowed.

**`type`** (string, default `http`)

`http` for Streamable HTTP, or `sse` for the older transport.

**`headers`** (object)

Headers for every request. References are allowed in the values.

The Relay follows a redirect only to the same origin, so headers never go to another server.

## Program entry

**`command`** (string, required)

The program. References are not allowed here.

**`args`** (string[])

The arguments, one text for each. References are allowed.

**`env`** (object)

Variables for the program. References are allowed in the values.

The program starts in your home folder. From the environment of the Relay, it gets only a few variables, such as `PATH` and `HOME`.

An entry must have exactly one of `url` and `command`. Any other field is an error.

## References

`${NAME}` is replaced by the value of a variable. The Relay looks in this order:

1. The environment of the Relay process
2. The file `~/.exposemcp/.env`

An MCP that was added by the Hub uses neither of them. It uses only its own secrets in `hub-mcps.json`.

## When the file changes

The Relay checks `mcp.json`, `.env` and `hub-mcps.json` every 2 seconds.

| Situation | Result |
| --- | --- |
| An entry is new | The MCP starts |
| An entry or a value that it uses changed | Only this MCP restarts |
| An entry is gone | The MCP stops |
| One entry has an error, or its variable is missing | Only this MCP does not run. The log has the reason |
| The file is not valid JSON or cannot be read | Nothing changes. The running MCPs continue |

## Limits for changes from the Hub

These limits apply only to `hub mcps add` and `hub mcps edit`:

| Value | Limit |
| --- | --- |
| Address | 2048 characters, without a user or password. References only in the path or query |
| Headers | 50, with names up to 256 and values up to 4096 characters |
| Command | 1024 characters |
| Arguments | 100, each up to 4096 characters |
| Variables | 100, with names up to 256 and values up to 4096 characters |
| Secrets | 50 for each change, each up to 8192 characters |

The headers `Authorization`, `Proxy-Authorization`, `Cookie` and `X-API-Key` must contain a reference.
