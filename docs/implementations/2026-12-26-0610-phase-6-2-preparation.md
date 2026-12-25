# Preparation of the first public release (phase 6.2)

- **Date:** 2026-12-26 06:10 WIB
- **Status:** Prepared. Nothing is published
- **Based on:** INF-06, INF-08 in [2026-12-26-0600-infrastructure-release.md](../requirements/2026-12-26-0600-infrastructure-release.md)

## Steps of the first release

| # | Step | Who |
|---|---|---|
| 1 | Back up the repository. Replace the author address in all commits (INF-06). Scan again | Agent |
| 2 | Create the public repository `maserde/exposemcp`, and push `main`. Wait until the checks pass | Agent, after the owner's approval |
| 3 | Turn on private vulnerability reporting | Agent, after the owner's approval |
| 4 | Publish the pre-release `0.1.0-rc.0` to npm with the 2FA code, from a temporary copy. The real `0.1.0` then comes from GitHub | Owner |
| 5 | On npmjs.com, connect the package with GitHub: user `maserde`, repository `exposemcp`, workflow `release.yml`, publishing allowed. The connection expires when it is not used within 2 days, so step 6 follows directly | Owner |
| 6 | Push the tag `v0.1.0` | Agent, after the owner's approval |
| 7 | Make the image public on GitHub, if it is private | Owner |
| 8 | Follow the README on an empty folder with the published files | Agent |

## Checks

| Check | Result |
|---|---|
| 183 automatic tests | Pass on macOS and on Linux |
| npm package, installed in an empty folder | Works, 5 files |
| Hub with only `compose.yml` | Starts |
| Image for ARM and Intel | Both start |
| `actionlint` with ShellCheck | No findings |
| Tag that does not match the versions | Stops before publishing |

**Not tested:** the workflows on GitHub, because the repository does not exist there yet.
