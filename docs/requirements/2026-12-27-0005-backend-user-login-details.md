# Backend: details of the login of users

- **Date:** 2026-12-27 00:05 WIB
- **Scope:** Login, sessions, invitations, and disconnecting a client
- **Related:** [BE-65](2026-12-26-1202-backend-user-login.md), which says what users can do, and [BE-93 to BE-97](2026-12-29-1640-backend-login-providers.md)

## Decisions

### BE-74. A login must be newer than the entry in the users list

**Status:** Accepted

**Decision:**
- Every console login asks for a new sign-in at the login provider, also when the browser still has a session there.
- A session of a user is valid only while their entry exists, and only if they signed in after the entry was created. The Hub checks this at every request.

**Why:** a person who was removed and added again must not get back in with an old session cookie. The check needs no list of sessions and no additional data in the cookie.

**Alternative rejected:** an own encrypted value with the ID of the entry in the cookie. It made the cookie about 45% larger.

### BE-75. Disconnecting a client ends its grant in the Hub

**Status:** Accepted

**Decision:** In one step, the Hub deletes the grant of the client with all its refresh tokens, and saves the time in `credentials.disconnected_at`. It refuses each token that was issued in the same second or earlier, or that has no issue time, with 401.

**Rules:**
- The login provider is not needed, because the Hub issued the tokens (BE-93).
- `disconnected_at` is never deleted, so an old token stays useless after the person connects the client again.
- A client is shown as disconnected until it is used again with a new login.
- A client that the owner blocked cannot be disconnected (409), and stays blocked.
- A client of another person, an API key and an unknown ID get the same answer (404).
- The audit log saves the disconnect with the actor `user`.

**Why:** an access token stays valid for up to 10 minutes. Without the saved time, the client could continue until then.

**Consequence:** a call that was already accepted when the person disconnects the client can still finish.

### BE-76. "My access" is only for users, not for the owner

**Status:** Accepted

**Decision:** the routes under `/api/v1/me` answer the owner with 403 `user_required`. Management routes answer a person whose role does not allow the request with 403 (BE-88).

**Why:** the owner is not on the users list and has access to every MCP, so "My access" would have no useful content.

### BE-77. The invitation never decides if a person is saved

**Status:** Accepted

**Decision:**
- Adding a person saves them first, and then sends the invitation. The answer has `invitation` with `sent`, with `failed` and the reason, or with `link_only` when the login provider cannot send invitations (BE-95).
- `hub users invite <email>` requests delivery again or returns the login link (BE-95). It is refused when the person has already used their account.
- Changing the access of a person sends nothing.
- With WorkOS, the setup checklist asks the owner to set two addresses in WorkOS: the "Initiate login URI" to `/auth/login` of the Hub, and the default redirect URI to `/auth/callback`. An invitation link does not start in the Hub. Without the first setting, WorkOS sends the person to `/auth/callback` without a login code, and the login fails.

**Why:** access must not depend on an email. A person who already has an account at the login provider can log in without an invitation.

### BE-78. Errors of the login provider are logged only with selected fields

**Status:** Accepted

**Decision:** the Hub logs the name, status, code, message and request ID of an error of the login provider, and never the complete error.

**Why:** the error of a refused login at WorkOS contains the email and a token for a login that is not finished. **Version 0.3.0 writes both to the log.**

## References

- [WorkOS: Initiate login URI](https://workos.com/docs/authkit/vanilla/nodejs)
- [WorkOS: sign in again](https://workos.com/docs/authkit/reauthentication)
