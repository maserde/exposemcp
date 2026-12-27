# Backend and infrastructure: the Relay runs directly on the host

- **Date:** 2026-12-26 01:06 WIB
- **Scope:** How the Relay and its MCPs run, how the Relay is installed, and what Docker Compose starts, MVP
- **Supersedes:** BE-06, BE-17, BE-20, BE-32, BE-33, BE-35, BE-36, BE-37, BE-40, BE-48, BE-49, BE-50, BE-51 and BE-52. Parts of BE-01, BE-02, BE-04, BE-05, BE-16, BE-28, BE-34, INF-01, INF-02, INF-03, INF-04 and ENG-06. Each replaced statement has a note in its document
- **Superseded by:** [2026-12-26-0140-backend-relay-linux-boot.md](2026-12-26-0140-backend-relay-linux-boot.md) (part of BE-54), [2026-12-26-0330-engineering-project-name.md](2026-12-26-0330-engineering-project-name.md) (part of BE-54), [2026-12-26-0400-backend-relay-npx.md](2026-12-26-0400-backend-relay-npx.md) (part of BE-54), [2026-12-27-1035-backend-mcp-management.md](2026-12-27-1035-backend-mcp-management.md) (part of BE-53)

## Context

Phases 4 and 5 isolated the MCPs: a Launcher, a network guard and common images for containers, and a host runner with admin rights, a separate OS user, approvals and a firewall for host programs. It worked, but it was about 5,000 of 20,700 lines of code, needed `sudo`, a second pairing and shared folders, and made simple MCPs hard to set up.

The owner decided to remove the isolation and to accept the risks. The last version with isolation has the git tag `isolated-mcps`.

## Decisions

### BE-53. The Relay is a normal program on the host and starts MCPs directly

**Status:** Accepted, partly superseded by BE-79

**Decision:** The Relay runs outside Docker, as the normal OS user. It starts every MCP with a `command` through the official MCP SDK, as the same user. There is no isolation, no approval, no separate user, no Launcher and no host runner.

**Rules:**
- The Hub can never add an MCP or change a command. Only someone on the machine of the Relay can, in `mcp.json` (BE-02).

  > **Superseded by BE-79 (2026-12-27):** This is the default. Someone on the machine can allow the Hub to manage URL MCPs, or all MCPs.
- `relay pair` shows the risks once and asks for a "yes". Scripts use `--accept-risks`.
- `mcp.json` has two kinds of entries: `url` (with `type` and `headers`) and `command` (with `args` and `env`). `runtime` and `image` do not exist. An MCP from an image uses `"command": "docker", "args": ["run", "-i", "--rm", ...]`.
- Local addresses such as `http://127.0.0.1:64344/stream` for an IDE work directly.
- The Hub part does not change: login, hidden MCPs, access per client, blocked tools and the audit log.

**Why:** the setup is one program, one pairing and one file, and IDEs, files, local databases and command line tools work without extra steps.

**Alternatives rejected:**
- Keep the Relay in Docker and run only a small runner on the host: two programs and a second pairing, with the same risks.
- Keep the isolation: safer, but too much code and too many steps for the owner's use.

**Risks, accepted by the owner on 2026-12-26 and passed on to the person who runs a Relay:**
- **High:** every MCP can do everything that its user can: read SSH keys, `.env` files and the secrets of other MCPs, and use Docker. This is also true for a harmful npm or Python package. A package without a fixed version can change at any start, and the Relay does not warn about it.
- **High:** access to an exposed terminal MCP means control of the user account. The Hub is the only protection.
- **High, if the Hub runs on the same machine:** a terminal MCP can also change the Hub through Docker. A separate machine for the Hub avoids this.
- **Medium:** on a client's device, the client takes these risks. That is why the pairing shows them.

### BE-54. The Relay is an npm package that starts at login without admin rights

**Status:** Accepted, partly superseded by BE-55, ENG-11 and BE-58

**Decision:** The Relay is a global npm package with one built JavaScript file. `relay start` starts it now and at every login of the user: with a LaunchAgent on macOS and a `systemd` user service on Linux. It never needs `sudo`.

> **Superseded by BE-55 (2026-12-26):** On Linux, it starts at boot, also without a login. macOS does not change.
>
> **Superseded by BE-58 (2026-12-26):** The package is not installed globally. Its commands start with `npx @exposemcp/relay`.

**Details, set during implementation:**

| Topic | Choice |
|---|---|
| Files | One folder, `~/.mcp-relay`, that only its user can open: `mcp.json`, `.env` for references such as `${GRAFANA_TOKEN}`, the pairing and the logs. `DATA_DIR` changes the folder |
| Changes | The Relay follows changes of `mcp.json`, `.env` and the pairing while it runs |
| Environment of an MCP | The SDK passes only variables such as `PATH` and `HOME`, plus `env` of the entry. The Relay takes `PATH` from the terminal that ran `relay start` |
| After an update | Run `relay start` again after an update of the Relay or Node.js |
| Other systems | `relay run` runs it in the terminal. `relay start` supports only macOS and Linux |
| Build | `esbuild` makes one file, because Node.js cannot run TypeScript from `node_modules` |
| Pairing | Only with `relay pair`. The variables `HUB_URL` and `PAIRING_TOKEN` are gone, because nobody would see the risks |

> **Superseded by ENG-11 (2026-12-26):** The folder is `~/.exposemcp`, and the package is `@exposemcp/relay`.
>
> **Superseded by BE-58 (2026-12-26):** To update the Relay, run `npx @exposemcp/relay@latest start`.

**Consequences:**
- The SDK starts each `command` MCP twice for a short time: first to find out its protocol version, then for the real connection. An older MCP that does not answer the first question needs 10 more seconds.
- A Linux server without a logged-in user needs `loginctl enable-linger` once.

  > **Superseded by BE-55 (2026-12-26):** `relay start` does this itself.

**Risk:**
- **Low:** if an MCP ignores the end of its input **and** the stop signal, and runs through `npx`, its processes can survive a stop of only this MCP. Stop them by hand.

### INF-05. Docker Compose starts only the Hub

**Status:** Accepted

**Decision:** There is one `compose.yml` with `hub` and `cloudflared`, and one image, `hub`. `docker compose up -d` starts the Hub. A machine that only has a Relay needs no Docker.

**Why:** the Relay is not a container anymore (BE-53).

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | Choose the npm package name before the first publication | BE-54 |
