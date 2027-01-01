# Plan: the console uses the API

- **Date:** 2027-01-01 22:40 WIB
- **Status:** Phases 1 to 3 are built and tested. Phase 4 is open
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

Checked: tests with a real Hub, and every page in headless Chrome at 1280 and 390 pixels as the owner, as a person with a custom role and as a listed person, also without a connection. The prototype still works.

Not verified:
- Login with a real login provider, and a real Relay. The Relay of the checks is the test connection.
- The WebStorm inspection (ENG-09).

## Phase 3: change the Hub

Built: the buttons of the prototype change the Hub.
- **Scope:** MCPs, access, people, MCP tool groups, API keys, apps, Relays, integrations, public addresses and the key of the Hub. A listed person can disconnect their own apps.
- **Rights:** a button appears only when the actions of the person allow it. The Hub still decides.
- **Problems:** the dialog stays open with the text of the Hub and what was typed. The lists are read again after every change, also after a problem, because a part can be saved.
- **New login:** the Hub wants a login from the last 10 minutes for sensitive changes. It opens in a new tab. The first tab then sends the change again, so nobody types it twice. Another person in the new tab ends the change.
- **Secrets (BE-80):** the browser encrypts them for the Relay. The encryption moved to `mcp-secret-encryption.ts` in `@exposemcp/shared`, without Node modules. `sideEffects: false` keeps the rest of that package out of the page.
- **Overlapping changes:** a form sends the version that it showed, so the Hub refuses to replace a newer one.

Checked: tests with a real Hub, a real Relay and the dummy MCP, and the changes in headless Chrome as the owner. A person with a custom role and a listed person were checked too. Loki and a new public address were checked only with values that the Hub refuses.

Not verified:
- A real login provider, Cloudflare and Loki. Invitations go to the fake WorkOS.
- The WebStorm inspection (ENG-09).

## After phase 3: the prototype is gone

The prototype build, its sample data and the parts that only it used are removed. The one build is `dist/index.html`. Parts of phases 1 to 3 above still mention the prototype, because it existed then.

## Remaining steps

4. **Test:** the development setup (INF-12) with a real Relay and a real login provider.

## Open items

- The members of a group are saved one by one (FE-02). After a problem halfway, the form names who is missing.
- A tool review cannot be undone, because the API has no way back.
- Vite warns about Node modules while it builds the console. The built page contains none of them.
- The API does not save what became of an invitation, so the Hub build has no such column.
- The API has no text search, so the pages search in the browser (FE-02).
- Custom roles and login providers have no pages.
