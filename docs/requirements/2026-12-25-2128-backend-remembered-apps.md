# Backend: client apps that register again

- **Date:** 2026-12-25 21:28 WIB
- **Scope:** Client apps that register again, MVP
- **Related:** BE-09, BE-60, BE-93, BE-103

## Context

Checked with a real Gemini account on 2026-12-25:

- Gemini registers as a new app, with a new `client_id`, each time an MCP is added. So limits for one `client_id` would not stay.
- Two registrations had the same user and exactly the same redirect addresses. These addresses belong to Google.

## Decision

### BE-46. The Hub remembers an app by its redirect addresses

**Status:** Accepted

**Decision:** A new registration with the same user and exactly the same redirect addresses uses the same client in the Hub, with the same access, limits and block. The Hub does this by itself when the redirect addresses allow it (BE-103).

**Rules:**
- All redirect addresses must be the same. One more or one less address makes it another app.
- It works only when all addresses are public `https://` addresses. Addresses on the computer of the user and app links such as `cursor://` can be used by other programs, so such an app is a new client each time.
- Blocking or changing the client works for all its registrations at once.
- The Hub logs `client_recognized` for each new registration, and the audit log shows the `client_id` that was used.

**Why:** the Hub sends the login code only to the redirect addresses of the app. Another app can copy the addresses, but it does not receive the code.

**Alternative rejected:** a new client for each registration. A limited or blocked app would get full access again by registering again.
