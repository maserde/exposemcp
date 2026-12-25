# Backend: installing the host runner

- **Date:** 2026-12-25 18:45 WIB
- **Scope:** How the host runner is built, published and installed, MVP
- **Supersedes:** none. Extends BE-06 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md) and BE-20 in [2026-12-25-1817-backend-host-user.md](2026-12-25-1817-backend-host-user.md)
- **Superseded by:** part of BE-33 by BE-50 in [2026-12-25-2359-backend-host-runner-build.md](2026-12-25-2359-backend-host-runner-build.md), [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-33)

## Context

The host runner needs admin rights, because it starts programs as different OS users (BE-20). If a normal program can change the files of an admin service, it can gain admin rights.

When Node.js is installed with nvm, the Node.js program and the global npm packages can both be changed without admin rights. A terminal MCP that runs as that user could therefore change a service that uses them directly.

## Decisions

### BE-33. The host runner is published as a global npm package

**Status:** Superseded by BE-54

**Decision:** The host runner is written in TypeScript and installed as a global npm package.

**Alternatives rejected:**
- A separate download that includes Node.js: not chosen by the owner.
- A Go program: a second language and no shared code.

**Details (Accepted 2026-12-25):**
- The npm package is only the way to deliver the files. The admin service never runs from the npm folder. A setup command prepares a protected copy:

  ```
  npm install -g <package>
  sudo relay-host install
  ```

- `relay-host install` copies the runner and its dependencies to a folder that only the admin can change, and adds an official Node.js version after checking its checksum. It does not use the installed Node.js, because the owner's user can change it.

  > **Superseded by BE-50 (2026-12-25):** the runner and its dependencies are one built file, `relay-host.mjs`, and only this file is copied. The rule about Node.js stays.

- The service and the `sudo relay-host approve` command both run from the protected copy.
- It runs through `launchd` on macOS and `systemd` on Linux. Windows is not supported in the MVP.
- There are no automatic updates. After `npm update`, the owner runs `sudo relay-host install` again.
- The package has few dependencies and no install scripts, and its versions are pinned.

  > **Superseded by BE-50 (2026-12-25):** the dependencies are inside the built file, so the published package installs none. Versions stay pinned for the build.

**Risks:**
- **High:** without the protected copy, any program that runs as the owner could gain admin rights.
- **Medium:** `sudo relay-host install` trusts the npm files at that moment. A harmful program that already runs as the owner could change them first. Run the install before approving any MCP with `--as-user`, and check the package version and checksum during an update.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | Choose the npm package name | BE-33 |
| 2 | **Closed by BE-37** ([2026-12-25-1856-backend-runner-connection.md](2026-12-25-1856-backend-runner-connection.md)). Original item: Choose how the Relay container and the host runner talk to each other, and how they check each other | BE-06, BE-33 |
