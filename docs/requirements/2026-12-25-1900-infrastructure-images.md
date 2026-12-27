# Infrastructure: container images

- **Date:** 2026-12-25 19:00 WIB
- **Scope:** Where the container images are built and published, MVP
- **Related:** INF-05, INF-06, INF-08

## Decisions

### INF-02. Public images on GitHub Container Registry

**Status:** Accepted

**Decision:** There is one image, `hub`. It is public on GitHub Container Registry. GitHub Actions builds and publishes it when a version is released (INF-08).

**Rules:**
- The image supports ARM and Intel/AMD processors (`linux/arm64` and `linux/amd64`).
- Each release has a fixed version, such as `1.2.0`. The Compose file uses that version, not `latest`.
- The image never contains secrets, `.env` files, `mcp.json` or settings.
- During development, the image is built locally. Nothing is published until the owner decides to.

**Why:** `docker compose up -d` works on every machine without a login or the source code.

**Alternatives rejected:**
- Private images: every machine would need `docker login` first.
- Build on each machine: needs the source code, and the first start is slow.

**Consequence:** anyone can download the image and read the code in it.
