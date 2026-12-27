# Infrastructure: the project is public

- **Date:** 2026-12-26 04:30 WIB
- **Scope:** Source code, Docker image and npm package
- **Related:** INF-02, INF-08

## Decision

### INF-06. Source code, image and npm package are public

**Status:** Accepted

**Decision:** These are public, with the MIT license:

| Part | Place |
|---|---|
| Source code | `github.com/maserde/exposemcp` |
| Docker image of the Hub | `ghcr.io/maserde/exposemcp-hub` (INF-08) |
| npm package | `@exposemcp/relay`, in the npm organization `exposemcp` |

**Why:** people trust a security tool more when they can read its code. The image and the package contain readable code anyway, and `npx` works without a login only with a public package.

**Rules:**
- Nothing is published before the owner approves the exact step.
- Before the first publication, the repository is checked for secrets and personal data. This was done on 2026-12-26, also for the history.
- Documents, code and commit messages never describe the owner's own machine, accounts or current setup: no real hostnames, open ports, installed security programs, or weaknesses. Write the general finding instead.
