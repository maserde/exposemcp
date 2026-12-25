# Backend: the Relay runs with npx

- **Date:** 2026-12-26 04:00 WIB
- **Scope:** Command and installation of the Relay, MVP
- **Supersedes:** part of BE-54 in [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md), and part of ENG-11 in [2026-12-26-0330-engineering-project-name.md](2026-12-26-0330-engineering-project-name.md)
- **Superseded by:** [2026-12-26-0600-infrastructure-release.md](2026-12-26-0600-infrastructure-release.md) (package content in BE-58)

## Decision

### BE-58. The commands of the Relay start with `npx @exposemcp/relay`

**Status:** Accepted

**Decision:** `npx @exposemcp/relay <command>` replaces the global command `relay`. Nothing must be installed first. The commands themselves do not change, for example `npx @exposemcp/relay start`.

**Rules:**
- `start` copies the Relay to `~/.exposemcp/relay.mjs`, and the service runs this copy. The cache of `npx` can be deleted at any time.
- `npx @exposemcp/relay@latest start` updates the Relay. A running Relay never updates by itself.
- Folders with `node_modules` are removed from the `PATH` that the MCPs get, because `npx` adds them.
- The package contains only the built file and has no dependencies.
- The command `hub` does not change. It exists only inside the container.

**Why:** the name `relay` is too general for a global command, and `npx` needs no installation.

**Alternatives rejected:**
- `exposemcp relay <command>` from a global package `exposemcp`: needs an installation first.
- Let the service run `npx`: it would need the internet at every start, and could run another version than before.

**Consequences:**
- It works for other people only after the package is published on npm (phase 6).
- The service uses the Node.js that ran `start`. Run `start` again after this version of Node.js was removed, for example by `nvm`.
