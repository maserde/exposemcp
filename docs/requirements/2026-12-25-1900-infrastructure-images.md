# Infrastructure: container images

- **Date:** 2026-12-25 19:00 WIB
- **Scope:** Where the container images are built and published, MVP
- **Supersedes:** none. Extends INF-01 in [2026-12-25-1859-infrastructure-compose.md](2026-12-25-1859-infrastructure-compose.md)
- **Superseded by:** [2026-12-25-1910-backend-container-network.md](2026-12-25-1910-backend-container-network.md) (part of INF-02), [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (part of INF-02)

## Decisions

### INF-02. Public images on GitHub Container Registry

**Status:** Accepted, partly superseded by BE-40 and INF-05

**Decision:** The `hub`, `relay`, `launcher` and common MCP images are public on GitHub Container Registry. GitHub Actions builds and publishes them when a version is released.

> **Superseded by BE-40 (2026-12-25):** There is one more public image, for the network guard.

> **Superseded by INF-05 (2026-12-26):** There is only one image, `hub`.

**Rules:**
- Each image supports ARM and Intel/AMD processors (`linux/arm64` and `linux/amd64`).
- Each release has a fixed version, such as `1.2.0`. The Compose files use that version, not `latest`.
- Images never contain secrets, `.env` files, `mcp.json` or settings.
- During development, images are built locally. Nothing is published until the owner decides to.

**Why:** `docker compose up -d` works on every machine without a login or the source code.

**Alternatives rejected:**
- Private images: every machine would need `docker login` first.
- Build on each machine: needs the source code, and the first start is slow.

**Consequence:** Anyone can download an image and read the compiled code in it.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Closed by INF-06** ([2026-12-26-0430-infrastructure-public-project.md](2026-12-26-0430-infrastructure-public-project.md)): it is public. Original item: Decide if the source repository is public or private. Until then, it is treated as private | INF-02 |
