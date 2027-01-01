# Plan: the console uses the API

- **Date:** 2027-01-01 22:40 WIB
- **Status:** Phases 1 and 2 are built and tested. Phases 3 and 4 are open
- **Decisions:** [FE-01 to FE-04](../requirements/2026-12-30-1148-frontend-console.md)

## Phase 1: serve the console and log in

Built: the Hub serves the console on `/`, in the image too. The console shows who is signed in and the role, and signs in and out. Its API code is generated.

Checked: tests with a real Hub and a fake WorkOS, login and logout in headless Chrome with the content security policy, and a build of the Hub image.

Not verified:
- Login with a real login provider.
- The WebStorm inspection (ENG-09).

## Phase 2: show the data of the Hub

Built: every page of the prototype shows data of the Hub.
- **Rights:** the menu and the lists follow the actions of the person. A page says so when the role cannot see everything. A listed person without a role sees only their own access.
- **Reading:** the lists are read after the login, and again on a page change when they are older than 10 seconds. The check of the public addresses runs apart from them, because the Hub asks Cloudflare and WorkOS. Tool calls come from the Hub with their filter, 25 at a time. A configuration comes from the Relay when its tab opens.
- **Problems:** data that is already on the page stays there, with the problem and a button to try again. An ended session shows the sign-in page.
- **Changes:** the console of a Hub has no button that changes something, so nothing pretends to be saved.

Checked: tests with a real Hub, and every page in headless Chrome at 1280 and 390 pixels as the owner, as a person with a custom role and as a listed person, also without a connection. The prototype still works.

Not verified:
- Login with a real login provider, and a real Relay. The Relay of the checks is the test connection.
- The WebStorm inspection (ENG-09).

## Remaining steps

3. **Change:** MCPs, access, people, MCP tool groups, API keys, Relays and settings, and the new login for sensitive changes.
4. **Test:** the development setup (INF-12) with a real Relay and a real login provider.

## Open items

- The API does not save what became of an invitation, so the Hub build has no such column.
- The API has no text search, so the pages search in the browser (FE-02).
- Custom roles and login providers have no pages.
