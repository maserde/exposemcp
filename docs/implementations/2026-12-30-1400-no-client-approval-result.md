# Result: clients connect without approval

- **Date:** 2026-12-30 14:00 WIB
- **Status:** Built and tested, also with Gemini. Released with version 0.8.0
- **Plan:** [2026-12-30-1300-no-client-approval-plan.md](2026-12-30-1300-no-client-approval-plan.md) ([BE-103](../requirements/2026-12-30-1300-backend-no-client-approval.md), [BE-104](../requirements/2026-12-30-1339-backend-consent-page-design.md))

The owner and people on the users list connect a client with one click on "Allow". Everyone else is refused after the login, and the Hub saves nothing about them.

## Differences from the plan

- The column `remember_app` is gone. The redirect addresses alone decide if an app is remembered (BE-46).
- `hub clients approve` keeps the limits of a client. Before, it replaced them with all tools of the MCP when `--mcp` was missing.
- The consent page and the error pages have a new design (BE-104).

## Security review

- **Medium, fixed:** an app got an MCP back at its next request after the owner had removed this MCP, while auto-approval was on. Now only "Allow" gives access.
- **Medium, fixed:** a limited or blocked app could get full access with a new registration, if it was not saved as remembered. Now the newest change of the owner on any client with the same addresses decides.
- **Low, accepted (BE-104):** the consent page loads a script from a CDN and allows inline styles. A changed file and all other scripts are blocked.
- No other finding in the consent page, the login flow and the check at each request.

## Behavior to know

- Clients of people who are not on the users list stop working after the update, also when the owner had approved them. Look at `hub clients list` before the update, and add these people with `hub users allow`.
- The migration `016_clients_without_approval` deletes waiting clients and the saved auto-approval switch. Going back does not restore them.
- A change of the login provider deletes all clients with their limits, also remembered ones.

## Checks

- 753 tests: 752 passed and 0 failed, with PostgreSQL 17 and Keycloak 26.8.4. One PostgreSQL test is always skipped. `npm run check` passed.
- The tests failed when the second check at "Allow" or the order of the clients was broken on purpose.
- The pages were checked in a real browser with example data: light and dark mode, phone size, 80 tools, a hostile app name, and without the CDN.
- WebStorm (ENG-09): no error in the changed files. Kept: warnings about SQL without a data source, `http` addresses and repeated code in tests, and missing `await` for Fastify replies.

## Live test

Gemini used the development setup (INF-12) with Keycloak 26.8.4, over Cloudflare Tunnel.

| Check | Result |
|---|---|
| First connection of the owner: works after "Allow", without approval or a second try | Passed |
| Tool call | Passed |
| Removed and added again with a limit to one tool: recognized, the page shows only this tool, the limit stays | Passed |
| A person who is not on the users list | Refused. No client and no email saved, no email in the log |

## Not verified

- Other real apps, such as Claude Code or Cursor.

## Update of a real Hub

A Hub and a Relay went from 0.7.0 to 0.8.0 on 2026-12-30. The Hub saved a copy of its database first. It was healthy after the update, the MCPs that were online before came online again, and a tool call of a connected app worked. The apps of the owner and of listed people stayed, and the one waiting app was deleted.
