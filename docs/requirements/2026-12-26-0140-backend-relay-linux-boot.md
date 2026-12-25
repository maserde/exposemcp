# Backend: the Relay starts at boot on Linux

- **Date:** 2026-12-26 01:40 WIB
- **Scope:** Automatic start of the Relay on Linux, MVP
- **Supersedes:** part of BE-54 in [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md)
- **Superseded by:** none

## Decisions

### BE-55. On Linux, `relay start` also turns on the start without a login

**Status:** Accepted

**Decision:** `relay start` runs `loginctl enable-linger` for its own user. `systemd` then starts the Relay at boot, also when nobody logs in, and keeps it running after a logout.

**Why:** the owner wants the Relay to come back by itself after a restart. A server often has no logged-in user.

**Rules:**
- It needs no `sudo` on Ubuntu 24.04. If a system refuses it, the Relay still runs, and `relay start` shows the command for an admin.
- `relay stop` does not turn it off again, because other services of the same user can need it.
- On macOS nothing changes: the Relay starts at login. A start before the login would need a system service with `sudo`.

**Tested (2026-12-26):** Ubuntu 24.04 with real `systemd` in a container, over SSH: start, logout, a killed Relay, a reboot without a login, and stop. A reboot of a real Ubuntu machine is not tested.

**Risk:**
- **Low:** other `systemd` user services of this user also start at boot from then on.
