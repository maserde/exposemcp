# Plan: the console uses the API

- **Date:** 2027-01-01 22:40 WIB
- **Status:** Phase 1 is built and tested. Phases 2 to 4 are open
- **Decisions:** [FE-01 to FE-04](../requirements/2026-12-30-1148-frontend-console.md)

## Phase 1: serve the console and log in

Built: the Hub serves the console on `/`, in the image too. The console shows who is signed in and the role, and signs in and out. Its API code is generated.

Checked: tests with a real Hub and a fake WorkOS, login and logout in headless Chrome with the content security policy, and a build of the Hub image.

Not verified:
- Login with a real login provider.
- The WebStorm inspection (ENG-09).

## Remaining steps

2. **Read:** every page of the prototype shows data of the Hub, with loading, error and empty states. Pages follow the role and the actions of the person.
3. **Change:** MCPs, access, people, MCP tool groups, API keys, Relays and settings, and the new login for sensitive changes.
4. **Test:** the development setup (INF-12) with a real Relay and a real login provider.

## Open items

- The API has no text search, so the pages search in the browser (FE-02).
- Custom roles and login providers have no pages.
