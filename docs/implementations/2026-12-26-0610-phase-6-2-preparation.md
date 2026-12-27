# Result: the first public release, 0.1.0 (phase 6.2)

- **Date:** 2026-12-26 06:10 WIB
- **Status:** Finished. `0.1.0` was published on 2026-12-26
- Related: INF-06, INF-08

The source is public at `maserde/exposemcp`, with private vulnerability reporting. The image and npm package are public.

## Good to know for a release

- Trusted publishing on npm is set up: user `maserde`, repository `exposemcp`, workflow `release.yml`. The next version needs only the version numbers, a commit and a tag.
- Nothing is published before the owner approves the step (INF-06).
- npm needs 1 to 5 minutes until a new version is visible.

## Checks

All passed:

- 183 automatic tests on macOS and Linux. `actionlint` with ShellCheck has no findings. A tag that does not match the versions stops before publishing.
- The npm package installs in an empty folder (5 files). The Hub starts with only `compose.yml`. Images for ARM and Intel start.
- Published: the image downloads without a login, `npx @exposemcp/relay` runs `0.1.0` with provenance from GitHub Actions, the released `compose.yml` matches the repository, and an existing Hub and Relay updated and then served a call.

**Not tested:** the complete setup from the README with new Cloudflare and WorkOS accounts.
