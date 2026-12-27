# Backend and infrastructure: the Relay runs directly on the host

- **Date:** 2026-12-26 01:06 WIB
- **Scope:** How the Relay and its MCPs run, how the Relay is installed, and what Docker Compose starts, MVP
- **Related:** BE-55, BE-58, BE-79, ENG-11

## Context

Before, a Launcher, a network guard and a host runner isolated the MCPs. This was about 5,000 of 20,700 lines of code, needed `sudo` and a second pairing, and made simple MCPs hard to set up. The owner decided to remove the isolation and to accept the risks. The last version with isolation has the git tag `isolated-mcps`.

## Decisions

### BE-53. The Relay is a normal program on the host and starts MCPs directly

**Status:** Accepted

**Decision:** The Relay runs outside Docker, as the normal OS user. It starts every MCP with a `command` through the official MCP SDK, as the same user. There is no isolation, no approval, no separate user, no Launcher and no host runner.

**Rules:**
- By default, the Hub cannot add an MCP or change a command. Only someone on the machine of the Relay can, in `mcp.json` (BE-02). That person can also allow the Hub to manage URL MCPs, or all MCPs (BE-79).
- `relay pair` shows the risks once and asks for a "yes". Scripts use `--accept-risks`.
- `mcp.json` has two kinds of entries: `url` (with `type` and `headers`) and `command` (with `args` and `env`). An MCP from an image uses `"command": "docker", "args": ["run", "-i", "--rm", ...]`.
- Local addresses such as `http://127.0.0.1:64344/stream` for an IDE work directly.
- The Hub still protects the access: login, hidden MCPs, access per client, blocked tools and the audit log.

**Why:** the setup is one program, one pairing and one file. IDEs, files, local databases and command line tools work without extra steps.

**Alternatives rejected:**
- Keep the Relay in Docker and run only a small runner on the host: two programs and a second pairing, with the same risks.
- Keep the isolation: safer, but too much code and too many steps for the owner's use.

**Risks, accepted by the owner on 2026-12-26 and passed on to the person who runs a Relay:**
- **High:** every MCP can do everything that its user can: read SSH keys, `.env` files and the secrets of other MCPs, and use Docker. This is also true for a harmful npm or Python package. A package without a fixed version can change at any start, and the Relay does not warn about it.
- **High:** access to an exposed terminal MCP means control of the user account. The Hub is the only protection.
- **High, if the Hub runs on the same machine:** a terminal MCP can also change the Hub through Docker. A separate machine for the Hub avoids this.
- **Medium:** on a client's device, the client takes these risks. That is why the pairing shows them.

### BE-54. The Relay is an npm package that starts at login without admin rights

**Status:** Accepted

**Decision:** The Relay is an npm package with one built JavaScript file. It is not installed globally: its commands start with `npx @exposemcp/relay` (BE-58). In these documents, `relay start` is short for `npx @exposemcp/relay start`.

`relay start` starts the Relay now and automatically later: at login with a LaunchAgent on macOS, and at boot with a `systemd` user service on Linux (BE-55). It never needs `sudo`.

| Topic | Choice |
|---|---|
| Files | One folder, `~/.exposemcp`, that only its user can open: `mcp.json`, `.env` for references such as `${GRAFANA_TOKEN}`, the pairing and the logs. `DATA_DIR` changes the folder |
| Changes | The Relay follows changes of `mcp.json`, `.env` and the pairing while it runs |
| Environment of an MCP | The SDK passes only variables such as `PATH` and `HOME`, plus `env` of the entry. The Relay takes `PATH` from the terminal that ran `relay start` |
| Updates | See BE-58. After an update of Node.js, run `relay start` again |
| Other systems | `relay run` runs it in the terminal. `relay start` supports only macOS and Linux |
| Build | `esbuild` makes one file, because Node.js [cannot run TypeScript from `node_modules`](https://nodejs.org/docs/latest-v24.x/api/typescript.html#type-stripping-in-dependencies) |
| Pairing | Only with `relay pair`. There are no variables for the Hub address or the pairing token, because nobody would see the risks |

**Consequence:** the SDK starts each `command` MCP twice for a short time: first to find out its protocol version, then for the real connection. An older MCP that does not answer the first question needs 10 more seconds.

**Risk:**
- **Low:** if an MCP ignores the end of its input **and** the stop signal, and runs through `npx`, its processes can survive a stop of only this MCP. Stop them by hand.

### INF-05. Docker Compose starts only the Hub

**Status:** Accepted

**Decision:** There is one `compose.yml` with `hub` and `cloudflared`, and one image, `hub`. `docker compose up -d` starts the Hub. A machine that only has a Relay needs no Docker.

**Why:** the Relay is not a container anymore (BE-53).
