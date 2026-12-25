# Result: the Relay runs directly on the host

- **Date:** 2026-12-26 01:10 WIB
- **Status:** Finished. Tested on the owner's Mac (macOS 26, ARM)
- **Based on:** BE-53, BE-54 and INF-05 in [2026-12-26-0106-backend-relay-on-host.md](../requirements/2026-12-26-0106-backend-relay-on-host.md)
- **Supersedes:** the results of [phase 4](2026-12-25-2243-phase-4-result.md) and [phase 5](2026-12-26-0043-phase-5-result.md)

The Relay is one program without Docker and without `sudo`. It starts the MCPs from `mcp.json` directly. The Launcher, the network guard, the host runner, the approvals and their images are removed. The old version has the git tag `isolated-mcps`.

## How to use it

| Task | Command |
|---|---|
| Start the Hub | `docker compose up -d` |
| Build the Relay during development | `npm run build -w @exposemcp/relay`. In this repository, `npx` then uses this build |
| Pair. It shows the risks and asks for the token | `npx @exposemcp/relay pair https://<hub address>` |
| Start it now and at every login | `npx @exposemcp/relay start` |
| Stop it, also at login | `npx @exposemcp/relay stop` |
| See the state, or the log lines of one request | `npx @exposemcp/relay status`, `npx @exposemcp/relay logs --request <id>` |

Example of `~/.exposemcp/mcp.json`. Secrets are in `~/.exposemcp/.env`:

```json
{
  "mcpServers": {
    "webstorm": { "url": "http://127.0.0.1:64344/stream" },
    "terminal": { "command": "npx", "args": ["-y", "@wonderwhy-er/desktop-commander@0.3.9"] },
    "time": { "command": "docker", "args": ["run", "-i", "--rm", "mcp/time"] },
    "example": { "command": "uvx", "args": ["some-mcp"], "env": { "TOKEN": "${MY_TOKEN}" } }
  }
}
```

## Checks

| Check | Result |
|---|---|
| Automatic tests | 163 passed |
| WebStorm, `npx`, `uvx`, `docker run` and two URL MCPs | Online, and tool calls of `npx`, `uvx`, `docker` and a URL worked |
| The terminal MCP has the normal rights of the user | Home folder, normal file rights and Docker work |
| Call through the public address | Passed, about 0.3 seconds. The same `requestId` is in both logs |
| The Relay is killed | macOS starts it again within 3 seconds, and no old MCP process stays |
| `npx @exposemcp/relay stop` | No process and no login entry stays |
| An older MCP that never answers the question for its version | Works after 10 seconds. Before the fix it never connected |
| First download of a package takes longer than 10 seconds | Works |
| `status` of a Relay that crashes again and again | Shows "restarting" and where the errors are, on macOS and Ubuntu 24.04. Before, it showed "running" on macOS and "stopped" on Linux |
| `systemd` file | Accepted by `systemd-analyze verify` in Debian |
| WebStorm inspection and a search for unused code | Clean, except hints that were accepted before |

## Not tested

- A reboot of a real Linux machine. **Closed (2026-12-26):** after a restart of the Mac and a login, the Relay started by itself. It waited for the Hub on the same Mac, and all test MCPs were online 39 seconds after the start of the Relay. `start` with a real `systemd` works too, see [BE-55](../requirements/2026-12-26-0140-backend-relay-linux-boot.md)
- PhpStorm, GoLand and DataGrip
- `npx` with the package from npm, because it is not published yet. **Closed for a local package (2026-12-26):** see [BE-58](../requirements/2026-12-26-0400-backend-relay-npx.md)
- A terminal MCP through the public address. It stayed hidden in the Hub
