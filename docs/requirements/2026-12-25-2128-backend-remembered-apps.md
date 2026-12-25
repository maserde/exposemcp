# Backend: client apps that register again

- **Date:** 2026-12-25 21:28 WIB
- **Scope:** Approval of client apps, MVP
- **Supersedes:** part of BE-09 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** none

## Context

Checked with a real Gemini account on 2026-12-25:

- Gemini registers as a new app, with a new `client_id`, each time an MCP is added.
- Adding the MCP fails while the app waits for approval. The next try is a new registration, so an approval for one `client_id` never helped.
- Both registrations had the same user and exactly the same redirect addresses. These addresses belong to Google and contain an ID that stayed the same.

## Decision

### BE-46. The owner can let the Hub remember an app by its redirect addresses

**Status:** Accepted

**Decision:** The owner can approve an app with `--remember-app`. A new registration with the same user and exactly the same redirect addresses then uses the same grant, without a new approval. This is off by default.

**Rules:**
- All redirect addresses must be the same. One more or one less address makes it another app.
- It works only when all addresses are public `https://` addresses. Addresses on the computer of the user and app links such as `cursor://` can be used by other programs, so they are refused.
- All registrations share one grant. Blocking or changing the grant works for all of them at once.
- The Hub logs `client_recognized` for each new registration, and the audit log shows the `client_id` that was used.

**Why:** WorkOS sends the login code only to the redirect addresses of the app. Another app can copy the addresses, but it does not receive the code.

**Alternatives rejected:**
- Remember every app automatically: weaker protection for all clients, although most of them do not need it.
- Let waiting apps connect without tools: not known if Gemini loads the tools again after the approval.

**Risk:**
- **Low:** WorkOS also supports the device code login, which does not use redirect addresses. An attacker could copy the addresses of a remembered app and trick the user into confirming a login that the user did not start.
