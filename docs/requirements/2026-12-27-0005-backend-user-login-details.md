# Backend: details of the login of users

- **Date:** 2026-12-27 00:05 WIB
- **Scope:** Login, sessions, invitations, and disconnecting a client
- **Supersedes:** the note "Not built yet" of BE-65 in [2026-12-26-1202-backend-user-login.md](2026-12-26-1202-backend-user-login.md). Extends BE-65
- **Superseded by:** none

BE-65 says what users can do. This document adds the rules that were needed to build it.

## Decisions

### BE-74. A login must be newer than the entry in the users list

**Status:** Accepted

**Decision:**
- Every console login asks for a new sign-in at WorkOS (`maxAge: 0`), also when the browser still has a session there.
- A session of a user is valid only while their entry exists, and only if they signed in after the entry was created. The Hub checks this at every request.

**Why:** a person who was removed and added again must not get back in with an old session cookie. The check needs no list of sessions and no additional data in the cookie.

**Alternative rejected:** an own encrypted value with the ID of the entry in the cookie. It made the cookie about 45% larger.

### BE-75. Disconnecting a client works at WorkOS first, then in the Hub

**Status:** Accepted

**Decision:**
1. The Hub deletes the authorization of the app at WorkOS, for all registrations of this client. The app can then not renew its login.
2. The Hub saves the time in `credentials.disconnected_at`. It refuses each token that was issued in the same second or earlier, or that has no issue time, with 401.

**Rules:**
- If WorkOS fails, the Hub saves nothing and the person sees an error. A repeated attempt removes what is left.
- `disconnected_at` is never deleted, so an old token stays useless after the person connects the app again.
- A client is shown as disconnected until it is used again with a new login.
- A client that the owner blocked cannot be disconnected (409), and stays blocked.
- A client of another person, an API key and an unknown ID get the same answer (404).
- The audit log saves the disconnect with the actor `user`.

**Why:** an access token stays valid for some minutes after WorkOS deleted the authorization. With only one of the two steps, the app could continue or come back.

**Consequence:** a call that was already accepted when the person disconnects the app can still finish.

### BE-76. "My access" is only for users, not for the owner

**Status:** Accepted

**Decision:** the routes under `/api/v1/me` answer the owner with 403 `user_required`. All management routes answer a user with 403 `owner_required`.

**Why:** the owner is not on the users list and has access to every MCP, so "My access" would have no useful content.

### BE-77. The invitation never decides if a person is saved

**Status:** Accepted

**Decision:**
- Adding a person saves them first, and then sends the invitation. The answer has `invitation` with `sent`, or with `failed` and the reason.
- `hub users invite <email>` sends it again. It is refused when the person has already used their account, because they need no invitation.
- Changing the access of a person sends nothing.
- The setup checklist asks the owner to set the "Initiate login URI" in WorkOS to `/auth/login` of the Hub, and the default redirect URI to `/auth/callback`. An invitation link does not start in the Hub. Without the first setting, WorkOS sends the person to `/auth/callback` without a login code, and the login fails.

**Why:** access must not depend on an email. A person who already has a WorkOS account can log in without an invitation.

**Consequence:** adding a person now sends them an email. Version 0.3.0 did not do this.

### BE-78. Errors of WorkOS are logged only with selected fields

**Status:** Accepted

**Decision:** the Hub logs the name, status, code, message and request ID of a WorkOS error, and never the complete error.

**Why:** the error of a refused login contains the email and a token for a login that is not finished. Version 0.3.0 writes both to the log.

## References

- [WorkOS: Initiate login URI](https://workos.com/docs/authkit/vanilla/nodejs)
- [WorkOS: sign in again](https://workos.com/docs/authkit/reauthentication)
- [WorkOS: end of an authorization](https://workos.com/docs/reference/workos-connect/revocation)
