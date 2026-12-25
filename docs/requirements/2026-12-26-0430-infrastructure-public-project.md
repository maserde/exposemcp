# Infrastructure: the project is public

- **Date:** 2026-12-26 04:30 WIB
- **Scope:** Source code, Docker image and npm package
- **Supersedes:** none. Extends INF-02 in [2026-12-25-1900-infrastructure-images.md](2026-12-25-1900-infrastructure-images.md)
- **Superseded by:** none

## Decision

### INF-06. Source code, image and npm package are public

**Status:** Accepted

**Decision:** The source code, the Docker image of the Hub and the npm package `@exposemcp/relay` are public.

**Why:** people trust a security tool more when they can read its code. The image and the package contain readable code anyway, and `npx` works without a login only with a public package.

**Rules:**
- Nothing is published before the owner approves the exact step.
- Before the first publication, the repository is checked for secrets and personal data.
- Documents, code and commit messages never describe the owner's own machine, accounts or current setup: no real hostnames, open ports, installed security programs, or weaknesses. Write the general finding instead.
- On 2026-12-26, such details were removed from ten older documents, and from the history before the first publication. No decision changed.

## Open items

| # | Item |
|---|---|
| 1 | **Closed (2026-12-26):** the license is MIT |
| 2 | **Closed (2026-12-26):** the owner publishes with the personal GitHub account `maserde`. The history stays, and its author address changes to the noreply address of this account before the first publication. A scan of all 64 commits found no secrets, hostnames or personal paths, only the work email address of the owner as the author |
| 3 | **Closed (2026-12-26):** the source code is at `github.com/maserde/exposemcp`. The npm organization is `exposemcp` |
| 4 | **Closed by INF-08** ([2026-12-26-0600-infrastructure-release.md](2026-12-26-0600-infrastructure-release.md)): `ghcr.io/maserde/exposemcp-hub` |
