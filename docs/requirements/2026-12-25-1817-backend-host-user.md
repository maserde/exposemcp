# Backend: OS user for host MCPs

- **Date:** 2026-12-25 18:17 WIB
- **Scope:** Which OS user the host runner uses to start host processes, MVP
- **Supersedes:** none. Extends BE-06 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md) and BE-17 in [2026-12-25-1809-backend-cli.md](2026-12-25-1809-backend-cli.md)
- **Superseded by:** [2026-12-25-2323-backend-host-folder-sharing.md](2026-12-25-2323-backend-host-folder-sharing.md) (part of BE-20), [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-20)

## Context

A terminal MCP that runs as the owner's OS user can do everything the owner can. This includes `docker compose exec hub hub keys create`, which would give it new access without a password (see the risk in BE-16). A separate user prevents this, but cannot reach the owner's files by default.

## Decisions

### BE-20. The OS user is chosen at approval, and the default is a separate user

**Status:** Superseded by BE-53

**Decision:** The host runner starts host processes as a separate OS user without Docker access, unless the owner chooses otherwise during approval.

| Example command | Result |
|---|---|
| `sudo relay-host approve terminal` | Separate user, no Docker access |
| `sudo relay-host approve terminal --allow ~/projects` | Separate user, with access to one shared folder |
| `sudo relay-host approve terminal --as-user <name>` | Runs as that user, after a warning |

> **Superseded by BE-49 (2026-12-25):** With `--allow` for a folder inside a home folder, the MCP can also open other files there that are readable for everyone. The runner shows a warning.

**Rules:**
- The choice is part of the approval fingerprint (BE-05). Changing it needs a new approval.
- The `--as-user` warning says that the MCP can also control the Hub if both run on the same machine and that user has Docker access.

**Why:** It is safe by default, and still supports MCPs that need the owner's files and tools.

**Alternatives rejected:**
- Always the owner's user: every host MCP could reach Docker.
- Always a separate user: MCPs that need the owner's full environment would not work.

**Consequences:**
- The separate user has no Git login, SSH keys or shell setup of the owner. Some tools need extra configuration.
- Host MCPs run with `--as-user` keep the BE-16 risk.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Closed by BE-49** ([2026-12-25-2323-backend-host-folder-sharing.md](2026-12-25-2323-backend-host-folder-sharing.md)). Original item: Test folder sharing on macOS, including protected folders such as Documents and Desktop | BE-20 |
