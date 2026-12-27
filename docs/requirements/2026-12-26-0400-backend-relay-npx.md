# Backend: the Relay runs with npx

- **Date:** 2026-12-26 04:00 WIB
- **Scope:** Command and installation of the Relay, MVP
- **Related:** BE-54, INF-08

## Decision

### BE-58. The commands of the Relay start with `npx @exposemcp/relay`

**Status:** Accepted

**Decision:** Every command is `npx @exposemcp/relay <command>`, for example `npx @exposemcp/relay start`. Nothing must be installed first.

**Rules:**
- `start` copies the Relay to `~/.exposemcp/relay.mjs`, and the service runs this copy. The cache of `npx` can be deleted at any time.
- `npx @exposemcp/relay@latest start` updates the Relay. A running Relay never updates by itself.
- Folders with `node_modules` are removed from the `PATH` that the MCPs get, because `npx` adds them.
- The package has no dependencies. INF-08 lists its content.
- The command `hub` exists only inside the container.

**Why:** the name `relay` is too general for a global command, and `npx` needs no installation.

**Alternatives rejected:**
- `exposemcp relay <command>` from a global package `exposemcp`: needs an installation first.
- Let the service run `npx`: it would need the internet at every start, and could run another version than before.

**Consequence:** the service uses the Node.js that ran `start`. Run `start` again after this version of Node.js was removed, for example by `nvm`.
