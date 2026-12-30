# Backend: clients connect without approval

- **Date:** 2026-12-30 13:00 WIB
- **Scope:** Who can connect a client, and what replaces the approval by the owner
- **Related:** BE-09, [BE-46](2026-12-25-2128-backend-remembered-apps.md), BE-59, [BE-60](2026-12-26-1044-backend-users.md), BE-62, BE-93, [BE-101](2026-12-30-1255-backend-mcp-group-link.md). [Plan](../implementations/2026-12-30-1300-no-client-approval-plan.md) and [result](../implementations/2026-12-30-1400-no-client-approval-result.md)

## Decision

### BE-103. Only the owner and users on the list can connect a client, and no client waits for approval

**Status:** Accepted

**Decision:** The consent page of the Hub (BE-93) replaces the approval by the owner. After the person clicks "Allow", the client works at once. A person who is not on the users list is refused.

| Who connects | Result |
|---|---|
| The owner | The client gets the tools of the MCP or MCP group link that it asked for |
| A user on the list | The client has the access of the user (BE-62) |
| Anyone else | Refused after the login, before the consent page |

**Rules for people who are not on the list:**
- The Hub creates no client, no grant and no token. The page shows the email of the login and says that the owner must add it to the users list.
- The Hub checks the list at every request, not only at the login.
- Refused is not blocked. When the owner adds the person later, they connect again and it works. A client that was blocked stays blocked (BE-60).
- The list decides, not the invitation email (BE-77).
- After the update, clients of such people that were approved before stop working. They work again, with the access of the user, when the person is added.

**Rules for clients of the owner:**
- The owner can limit or block a client later. A client that already has access to the MCP keeps its limits when it connects again.
- Only a click on "Allow" gives access. When the owner removes an MCP from a client, it does not come back at a later request.
- `hub clients approve` unblocks a client and keeps its limits, if the command gives no new access.
- An MCP without known tools is refused with a clear message (BE-59).
- The consent page also shows the tools that the client will get.
- The log and the audit log contain `client_admitted`, with the redirect addresses.

**API keys** do not change.

**Why:** the approval repeated a question that the person had just answered on the consent page. The first connection always failed, and Gemini shows only "We had trouble connecting to this server" (checked on 2026-12-25). Access is still decided by the login, the users list and the allowed tools.

**Alternatives rejected:**
- Keep the approval and use auto-approval: the default stays difficult, and there are two ways to connect.
- Let people who are not on the list wait: a second list of people, next to the users list.

**Risk:**
- **Medium, high when a terminal or database MCP is exposed:** when somebody tricks the owner into a login and a click on "Allow", that client gets access at once. Blocking it later does not undo what it already did. The consent page must show the redirect address and the tools clearly.
