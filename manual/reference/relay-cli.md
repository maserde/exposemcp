# Relay commands

Run the commands of the Relay with `npx` on the machine of the Relay, as the user who owns the MCPs. They need Node.js 24 or later and no administrator rights.

```bash
npx @exposemcp/relay <command>
```

## Commands

| Command | What it does |
| --- | --- |
| `pair <hub address> [--accept-risks]` | Connects this Relay with a Hub. Asks for the pairing token |
| `start` | Installs the Relay as a service and starts it. Also used for updates |
| `stop` | Stops the Relay and removes the service |
| `run` | Runs the Relay in the terminal, for example on a system without launchd or systemd |
| `status` | Shows the service, the Hub and the management level |
| `management` | Shows the management level |
| `management off\|url\|all [--accept-risks]` | Changes the management level |
| `identity rotate` | Replaces the key of the Relay, signed with the old one |
| `logs --request <id>` | Shows the log lines of one request |
| `backup export [file]` | Writes an encrypted export |
| `backup restore <file> [--replace]` | Restores an export |

`--json` prints the result as JSON. `--help` shows the commands, and `backup --help` or `pair --help` shows the help of one group or command. Unknown or extra options are refused.

`logs` prints readable lines, like `hub logs`. For scripts, use `logs --request <id> --json`.

## Accepting risks

`pair` and a higher management level explain the risks and ask you to type `yes`. A script has no terminal and must use `--accept-risks`.

## The service

| System | File |
| --- | --- |
| macOS | `~/Library/LaunchAgents/dev.exposemcp.relay.plist` |
| Linux | `~/.config/systemd/user/exposemcp-relay.service` |

`start` copies the program to `~/.exposemcp/relay.mjs` and saves these values for the service:

- the path of Node.js
- `PATH` of your terminal, without folders of `node_modules`
- `DATA_DIR`, and `LOG_LEVEL` if it is set

Run `start` again after you changed Node.js, installed a new program for an MCP, or want another log level:

```bash
LOG_LEVEL=debug npx @exposemcp/relay start
```

On Linux, `start` also turns on "linger", so the service runs without a login. `stop` leaves it on, because other services can need it.

## States of the service

| State | Meaning |
| --- | --- |
| `running` | The Relay runs |
| `restarting` | It stopped by itself and starts again. `status` shows where to find the reason |
| `stopped` | It does not run and does not start by itself |

The status shows the service, not the connection. Use `hub relays list` to see whether the Relay is online.
