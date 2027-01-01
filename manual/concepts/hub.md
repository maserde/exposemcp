# The Hub

The Hub is the public service of ExposeMCP. Every request from an AI app or a script goes through it, and it decides what is allowed. It does not start MCPs, and it does not know their secrets.

## What the Hub does

- Uses one [login provider](../configuration/login-providers.md) to check who signs in.
- Registers AI apps, asks for consent and issues tokens for one address at a time.
- Gives every exposed MCP and every enabled MCP group link its own public address.
- Checks the credential and the tool of every request.
- Sends allowed calls to the Relay that offers the MCP.
- Records tool calls and changes.
- Manages the tunnel and DNS records through Cloudflare. MCP addresses do not need registration at the login provider.

## The two containers

Docker Compose starts two services from the same image:

| Service | What it does |
| --- | --- |
| `hub` | Runs the Hub. It has the data volume |
| `cloudflared` | Opens the Cloudflare Tunnel. It can read only the tunnel token |

Both run as a user without root rights, with a read-only file system and no Linux capabilities. **The Hub publishes no port.** The only way in from outside is the tunnel.

## How you control the Hub

### With the command line

The `hub` command runs inside the container:

```bash
docker compose exec hub hub relays list
```

It needs no password. It talks to the running Hub through a socket file in the data folder.

> [!WARNING]
> Whoever can run commands in the Hub container controls the Hub. Protect the account that manages Docker on that machine.

### With the API

The Hub has a [REST API](../reference/rest-api.md) for its console. It accepts only the login session of a browser. An API key for MCPs cannot open it.

The built-in roles are `owner` and `user`. A listed person can also have one custom role:

| Role | Can do |
| --- | --- |
| `owner` | Everything in the Hub |
| `user` | See their own profile, MCPs and apps, and disconnect their own apps |
| Custom role | Everything a `user` can do, plus the management actions assigned to them |

> [!NOTE]
> The management pages of the console are not available yet. A person with a custom role signs in and uses the API.

## Which addresses the Hub serves

| Address | Serves |
| --- | --- |
| `https://hub.example.com` | Console login, OAuth, the API and the connection of the Relays |
| `https://mcp-<name>.example.com` | One MCP, at the path `/mcp`, and its login information |

The two are strictly separate. The address of an MCP never answers the login or the API.

## Where the Hub keeps its data

All data is in the `/data` volume: the database, the activity list, the two key files, the backups and the logs. The page [Data and encryption](../internals/data-and-encryption.md) lists every file.

> [!CAUTION]
> Never run `docker compose down -v`. The `-v` deletes the volume with all data, keys and automatic backups.

## What happens when the Hub is down

- No client can call a tool, and nobody can log in.
- Each Relay tries again until the Hub is back. The wait between two attempts grows up to 30 seconds.
- The MCPs on the Relay keep running.
