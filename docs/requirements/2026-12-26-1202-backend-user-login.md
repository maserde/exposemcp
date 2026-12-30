# Backend: login and roles of users

- **Date:** 2026-12-26 12:02 WIB
- **Scope:** Who can log in to the console, and what they can see
- **Related:** BE-60, BE-62, [BE-94](2026-12-29-1640-backend-login-providers.md) (login providers), [BE-86 to BE-89](2026-12-28-1545-backend-custom-roles.md) (custom roles). Details in [BE-74 to BE-78](2026-12-27-0005-backend-user-login-details.md). Built, and part of version 0.4.0

## Decision

### BE-65. Users on the list can log in, with a role from the Hub

**Status:** Accepted

**Decision:** The login provider (BE-94) handles the account, the login methods and the verification of the email. The Hub decides the role and the access. There are two built-in roles, and the owner can create more (BE-86):

| Role | Who | Can do |
|---|---|---|
| `owner` | The owner of the Hub | Everything |
| `user` | A person on the users list (BE-60) | See their own data on "My access", and disconnect their own clients |

**Flow:**
1. The owner adds an email, and chooses MCP tool groups or direct access (BE-62).
2. The login provider sends an invitation, or the owner shares a login link (BE-77, BE-95).
3. The person logs in on the page of the login provider. The Hub checks that the email is verified and on the list, and saves the user ID of the person in `users`.
4. Anyone who is not on the list is refused, also with a valid account at the login provider.

**Rules:**
- After the first login or first client, the saved user ID decides who the person is, not the email.
- The built-in role is not saved. It follows from the owner account and the users list. `GET /api/v1/session` returns it as `role`.
- "My access" shows the MCPs with their addresses, the allowed tools and the connected clients of the person. Users cannot change their access.
- A person who disconnects a client can connect it again only with a new login. A client that the owner blocked stays blocked.
- Users have their own routes under `/api/v1/me`. These take the person from the session, never from the request.
- All other management routes need the owner or a custom role with the right action (BE-88), behind one shared check. A test calls each of them as a `user` and expects a refusal.
- Removing a person ends their console access from the next request, together with their clients.
- The owner turns login methods on and off at the login provider.

**Why:** people can see and disconnect their own clients without asking the owner, and the login provider already does the difficult part.

**Alternatives rejected:**
- Only the owner logs in at first (BE-63): the owner changed this decision.
- Roles in WorkOS: they belong to organizations, which the Hub does not use.

**Risks:**
- **High:** a route without the role check would open management to users. The shared check and the test reduce this.
- **Medium:** WorkOS lets a person accept an invitation without an organization with any email address. The list in the Hub decides, not the invitation.
- **Medium:** hiding a page in the frontend protects nothing. The Hub checks every request.

## References

- [WorkOS: invitations](https://workos.com/docs/authkit/invitations)
