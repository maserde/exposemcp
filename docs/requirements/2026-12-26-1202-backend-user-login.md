# Backend: login and roles of users

- **Date:** 2026-12-26 12:02 WIB
- **Scope:** Who can log in to the dashboard, and what they can see
- **Supersedes:** BE-63 and BE-64 in [2026-12-26-1158-backend-dashboard-login.md](2026-12-26-1158-backend-dashboard-login.md), parts of R4 and BE-10 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md), and of BE-60 in [2026-12-26-1044-backend-users.md](2026-12-26-1044-backend-users.md)
- **Superseded by:** [2026-12-27-0005-backend-user-login-details.md](2026-12-27-0005-backend-user-login-details.md) (only the note "Not built yet")

**Not built yet.** In version 0.2.0, only the owner can log in.

> **Superseded by BE-74 to BE-78 (2026-12-27):** It is built, but not released. In version 0.3.0, only the owner can log in.

## Decision

### BE-65. Users on the list can log in, with a fixed role

**Status:** Accepted

**Decision:** WorkOS AuthKit handles the invitation, the account, the login methods and the verification of the email. The Hub decides the role and the access. There are two fixed roles:

| Role | Who | Can do |
|---|---|---|
| `owner` | The owner of the Hub | Everything |
| `user` | A person on the users list (BE-60) | See their own data on "My access", and disconnect their own clients |

**Flow:**
1. The owner adds an email, and chooses access groups or direct access (BE-62).
2. The Hub asks WorkOS to send an invitation.
3. The person logs in on the AuthKit page. The Hub checks that the email is verified and on the list, and saves the WorkOS ID of the person in `users`.
4. Anyone who is not on the list is refused, also with a valid WorkOS account.

**Rules:**
- After the first login or first client, the saved WorkOS ID decides who the person is, not the email.
- A person who disconnects an app can connect it again only with a new login. A client that the owner blocked stays blocked.
- The role is not saved. It follows from the owner account and the users list.
- "My access" shows the MCPs with their addresses, the allowed tools and the connected clients of the person. Users cannot change their access.
- `GET /api/v1/session` also returns `role`.
- Users have their own routes under `/api/v1/me`. These take the person from the session, never from the request.
- All other management routes stay only for the owner, behind one shared check. A test calls each of them as a `user` and expects a refusal.
- Removing a person ends their dashboard access from the next request, together with their clients.
- The dashboard login uses the AuthKit page instead of going directly to Google. The owner turns login methods on and off in WorkOS.
- When the invitation cannot be sent, the person stays on the list, and the Hub shows the reason.

**Why:** people can see and disconnect their own clients without asking the owner, and WorkOS already does the difficult part.

**Alternatives rejected:**
- Only the owner logs in at first (BE-63): the owner changed this decision.
- Roles in WorkOS: they belong to organizations, which the Hub does not use.
- Roles and permissions that the owner can edit: not needed for two roles (ENG-01).

**Risks:**
- **High:** until now, a login always meant the owner. A route without the role check would open management to users. The shared check and the test reduce this.
- **Medium:** WorkOS lets a person accept an invitation without an organization with any email address. The list in the Hub decides, not the invitation.
- **Medium:** hiding a page in the frontend protects nothing. The Hub checks every request.

## References

- [WorkOS: invitations](https://workos.com/docs/authkit/invitations)
