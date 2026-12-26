# Backend: login to the dashboard

- **Date:** 2026-12-26 11:58 WIB
- **Scope:** Who can log in to the dashboard, now and later
- **Supersedes:** none. Extends BE-10 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md) and BE-62 in [2026-12-26-1156-backend-access-groups.md](2026-12-26-1156-backend-access-groups.md)
- **Superseded by:** [2026-12-26-1202-backend-user-login.md](2026-12-26-1202-backend-user-login.md) (BE-63 and BE-64)

## Decisions

### BE-63. Only the owner logs in now, and the design allows a login for users later

**Status:** Superseded by BE-65

**Decision:** In the first version of the dashboard, only the owner can log in, as in BE-10. The backend and the frontend are designed so that users on the list can get their own login later, without a rewrite.

**Why:** the first version stays smaller and safer.

### BE-64. What is prepared now for the login of users

**Status:** Superseded by BE-65

**Decision:** Only these three things are prepared. Everything else waits until users can really log in (ENG-01).

| Prepared now | Later use |
|---|---|
| `GET /api/v1/session` also returns `role`, which is always `owner` now | The frontend shows pages by role. `user` is added later |
| An entry in `users` saves the WorkOS ID of the person, when WorkOS confirms the verified email for the first time | The login finds the right user, also after a change of the email |
| All existing routes stay only for the owner | Users get separate routes under `/api/v1/me`, which take the user from the session and never from the request |

**Why:** a mistake in a new route for users cannot open the routes of the owner.

**Alternative rejected:** a full system of roles and permissions now, because there is only one role.

**Risk:**
- **Medium:** hiding a page in the frontend protects nothing. The Hub must check every request.
