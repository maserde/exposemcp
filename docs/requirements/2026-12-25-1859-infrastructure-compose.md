# Infrastructure: Compose files

- **Date:** 2026-12-25 18:59 WIB
- **Scope:** How the platform is started with Docker Compose, MVP
- **Supersedes:** none. Extends BE-01 and BE-04 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (most of INF-01)

## Decisions

### INF-01. One Compose file for the Hub, one for the Relay, and one that includes both

**Status:** Accepted, partly superseded by INF-05

> **Superseded by INF-05 (2026-12-26):** There is one file, `compose.yml`, with `hub` and `cloudflared`. This replaces the table and the first two rules below.

**Decision:**

| File | Starts |
|---|---|
| `compose.yml` | Includes both files below: Hub and Relay on one machine |
| `compose.hub.yml` | `hub` and `cloudflared` |
| `compose.relay.yml` | `relay` and `launcher` |

In every case, the command is `docker compose up -d`. On a machine that only needs a Relay, the owner downloads the Relay file and saves it as `compose.yml`.

**Rules:**
- A service is defined in only one file.
- MCP containers are not in the Compose files. The Launcher starts them (BE-32).
- Before setup is finished, `cloudflared` and the Relay wait and log "waiting for setup". They do not restart again and again.

  > **Superseded by INF-05 (2026-12-26):** This stays true for `cloudflared`, and the Relay also waits for its pairing outside Docker.

**Why:** The plain command works for both cases, a Relay machine does not start an unused Hub, and nothing is written twice.

**Alternatives rejected:**
- One file with everything: every Relay machine would also start a Hub.
- One file with profiles: the plain command would need an extra setting.

**Risk:**
- **High:** with the Hub and Relay on one machine, a host MCP approved with `--as-user` can also control the Hub through Docker (BE-16, BE-20).

  > **Superseded by BE-53 (2026-12-26):** This is true for every terminal MCP, not only with `--as-user`.
