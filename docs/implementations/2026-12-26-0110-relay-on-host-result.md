# Result: the Relay runs directly on the host

- **Date:** 2026-12-26 01:10 WIB
- **Status:** Finished. Tested on the owner's Mac (macOS 26, ARM)
- Related: BE-53, BE-54, BE-55, BE-58, INF-05. Replaces the results of phases [4](2026-12-25-2243-phase-4-result.md) and [5](2026-12-26-0043-phase-5-result.md)

The Relay is one program without Docker and `sudo`. It starts the MCPs of `mcp.json` directly. The Launcher, guard, host runner, approvals and their images are removed (git tag `isolated-mcps`).

## How to use it

| Task | Command |
|---|---|
| Start the Hub | `docker compose up -d` |
| Build the Relay in development (then `npx` uses this build in the repository) | `npm run build -w @exposemcp/relay` |
| Pair (shows the risks, asks for the token) | `npx @exposemcp/relay pair https://<hub address>` |
| Start now and at every login | `npx @exposemcp/relay start` |
| Stop, also at login | `npx @exposemcp/relay stop` |
| State, or log lines of one request | `npx @exposemcp/relay status`, `npx @exposemcp/relay logs --request <id>` |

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

All passed:

- 163 automatic tests. WebStorm, `npx`, `uvx`, `docker run` and two URL MCPs online, with tool calls.
- The terminal MCP has the normal rights of the user (home folder, files, Docker).
- A call through the public address takes about 0.3 seconds, with the same `requestId` in both logs.
- macOS restarts a killed Relay within 3 seconds, and no old MCP process stays. `stop` leaves no process and no login entry.
- An older MCP that never answers the version question works after 10 seconds. A first package download longer than 10 seconds works.
- `status` shows "restarting" and where the errors are for a crashing Relay, on macOS and Ubuntu 24.04.
- The `systemd` file passes `systemd-analyze verify` in Debian.
- After a Mac restart and login, the Relay started by itself. `start` with a real `systemd` works (BE-55).

## Not tested

- A reboot of a real Linux machine.
- PhpStorm, GoLand and DataGrip.
- `npx` with the package from npm was tested later (phase 6.2).
- A terminal MCP through the public address (it stayed hidden).
