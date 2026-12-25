# Infrastructure: how a version is released

- **Date:** 2026-12-26 06:00 WIB
- **Scope:** Names, versions and publication of the Hub image and the Relay package
- **Supersedes:** the image name in ENG-11 ([2026-12-26-0330-engineering-project-name.md](2026-12-26-0330-engineering-project-name.md)), and the content of the npm package in BE-58 ([2026-12-26-0400-backend-relay-npx.md](2026-12-26-0400-backend-relay-npx.md))
- **Superseded by:** none

## Decision

### INF-08. A version tag publishes the image and the npm package

**Status:** Accepted. The image name is the proposal of 2026-12-26, which the owner can still change before the first publication

**Decision:** A Git tag such as `v0.1.0` starts GitHub Actions. It runs all checks, publishes the image `ghcr.io/maserde/exposemcp-hub:0.1.0` for Intel and ARM, publishes `@exposemcp/relay`, and creates a GitHub release with `compose.yml`.

**Rules:**
- All packages and `compose.yml` have the same version as the tag. Otherwise nothing is published.
- There is no `latest` tag for the image.
- No npm token is stored. GitHub proves its identity to npm (trusted publishing). npm needs an existing package for this, so the owner publishes the first version by hand.
- The checks run on Linux only. The code is the same on macOS, except `login-service.ts`, and the tests do not start a real service. When this file changes, test `start`, `status` and `stop` on a real Mac and on Linux before the release.
- Actions are pinned to a commit. Only the jobs that publish have write rights.
- The npm package contains the built file, the README, the license, and the license texts of all libraries in the built file.

**Consequence:** the Hub host needs at least 1 GB of free memory. An export or restore uses about 400 MB for a short time, because of the password protection of the `age` format.
