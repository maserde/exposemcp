# Result: the first public release, 0.1.0 (phase 6.2)

- **Date:** 2026-12-26 06:10 WIB
- **Status:** Finished. Version `0.1.0` was published on 2026-12-26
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

## Checks with the published version

| Check | Result |
|---|---|
| Image, downloaded without a login | Public, for Intel and ARM. The Hub starts as in the README |
| `npx @exposemcp/relay` with an empty cache | Runs `0.1.0`. npm shows that GitHub Actions built it (provenance) |
| `compose.yml` from the GitHub release | Same file as in the repository |
| Update of an existing Hub and Relay, then a tool call over the public address | Works |

**Good to know for the next release:**
- npm needs 1 to 5 minutes until a new version is visible.
- Trusted publishing and the rights of the image are set up. The next version needs only the version numbers, a commit and a tag.

**Not tested:** the complete setup from the README with new Cloudflare and WorkOS accounts.
