# Backend: login providers and tokens of the Hub

- **Date:** 2026-12-29 16:40 WIB
- **Scope:** Who checks the login of a person, and who issues the tokens of MCP clients
- **Related:** BE-09, BE-18, BE-46, BE-60, [BE-65](2026-12-26-1202-backend-user-login.md), [BE-74 to BE-78](2026-12-27-0005-backend-user-login-details.md)

The **login provider** checks who a person is: WorkOS, Keycloak or an own backend. The **Hub** issues the tokens for MCP clients and decides the access.

## Decisions

### BE-93. The Hub issues the tokens of MCP clients

**Status:** Accepted

**Decision:** The Hub is the OAuth authorization server for all MCP clients. The login provider is used only to check the person.

**Flow:**
1. The client registers at the Hub and starts the login there.
2. The Hub sends the browser to the page of the login provider. The Hub never sees a password.
3. The Hub gets the identity and applies the users list and the approval rules (BE-09, BE-60).
4. The Hub shows a consent page with the name of the client, its redirect address and the MCP.
5. The Hub issues an access token for exactly this MCP, and a refresh token.

**Rules:**
- An access token is valid for 10 minutes.
- At each renewal, the Hub asks the login provider if the login of the person is still valid:
  - The provider refuses: the Hub ends the grant.
  - The provider cannot be reached: the Hub refuses the renewal and keeps the grant, so the client can try again.
  - A successful check counts for 30 seconds, because some clients send the same renewal twice. So a disabled person can keep access up to 30 seconds longer.
- The refresh token of the login provider is stored encrypted and never leaves the Hub, except to the provider.
- API keys do not depend on the login provider.
- There is no device code login, because it does not use the redirect addresses that BE-46 trusts.
- A trusted library implements the protocol (ENG-03).

**Why:** login works in a standard way at almost every provider. Client registration, tokens for one MCP and revocation do not. With these in the Hub, every provider gets the same features and the same security rules.

**The consent page is needed:** the login provider sees only one app, the Hub. Without this page, an unknown client could use an existing login of the person to get a token unnoticed.

**Alternatives rejected:**
- Each login provider issues the tokens: every own backend would have to build registration, tokens for one MCP, renewal and revocation.
- Ask the login provider at every tool call: a remote call each time, and all calls stop when the provider is down.

**Risks:**
- **High:** an error in the token service affects every MCP. The library, its settings and the consent page need a security review before the release.
- **Medium:** clients can register without a login, and the Hub reads metadata from addresses that clients choose. Both need limits, and private addresses must be refused.
- **Medium:** when the login provider is down, OAuth clients lose access within 10 minutes.

### BE-94. Each Hub uses one login provider, which must support OpenID Connect

**Status:** Accepted

**Decision:** The owner connects WorkOS, Keycloak or an own backend. The console and the MCP clients use the same login provider. OAuth 2.0 without OpenID Connect (OIDC) is not supported.

**An own backend must offer:**

| Item | Needed for |
|---|---|
| Discovery and signed ID tokens | Finding the addresses and keys, and proving the login |
| Authorization code flow with PKCE | A protected login |
| A stable user ID (`sub`) | Recognizing the person (BE-65) |
| `email` and `email_verified` | Linking the person to the users list once |
| `auth_time`, and a new sign-in on request | BE-74 |
| Refresh tokens that stop working when the account is disabled | BE-93 |

- The Hub tests the settings before it saves them (BE-11), and names what is missing.
- WorkOS keeps its official SDK for the login, because its OIDC documents show no `auth_time`.

**Why:** OAuth 2.0 has no standard way to say who a person is. An own mapping for each backend could link somebody to the account of another person.

**Consequence:** nobody can log in while the login provider is down.

### BE-95. Sending an invitation is optional for a login provider

**Status:** Accepted

**Decision:** WorkOS sends invitations as before. An own backend can offer one documented endpoint for it. Without it, and with Keycloak, the Hub shows a login link, and the owner sends it to the person.

**Rules:**
- The answer of the API then says `link_only`, so the owner sees that no email was sent (BE-77).
- The link is the normal login address of the Hub and contains no secret. Only a verified email on the users list gives access.
- The Hub cannot create an account at such a provider.

**Why:** the Hub needs no email server, and an own backend needs no additional work.

**Alternatives rejected:**
- The Hub sends emails itself: every such Hub would need SMTP settings.
- The endpoint is required: more work for every own backend.
- Invitations through the Admin API of Keycloak: they need the role `manage-users`, with which the Hub could also set the password of every person in the realm. `view-users` and `query-users` get 403 (tested with Keycloak 26.8.4; fine-grained admin permissions not tested).

### BE-96. Every existing Hub changes to the tokens of the Hub with the update

**Status:** Accepted

**Decision:** The update ends the MCP tokens of WorkOS. The Hub does not support both systems at the same time.

**What changes for an existing Hub:**
- API keys, the users list, roles, MCP tool groups and the links to WorkOS accounts stay.
- Every OAuth client must log in again and gets a new ID. Clients of listed users get their access at once (BE-60).
- Clients of the owner and of people who are not on the list can need a new approval. Clients of the owner do not need it while auto-approval is on (BE-57).
- Old approvals are not moved automatically, because the name of a client cannot be trusted.

The release notes must say this clearly.

**Why:** two token systems would double the most sensitive code for a change that happens once.

### BE-97. The owner can change the login provider with the local CLI

**Status:** Accepted

**Decision:** The change is possible only with the `hub` CLI on the Hub machine, after a warning and a confirmation.

**Steps:**
1. The Hub tests the new settings. If they do not work, nothing changes.
2. All console sessions and OAuth grants end. API keys continue to work.
3. The first login with a verified email links the owner and each listed user again, once.

**Rules:**
- The Hub saves which login provider a user ID belongs to. An ID of one provider never matches a person of another provider.
- MCPs, roles, MCP tool groups and direct access stay.
- Approvals follow the same rules as in BE-96.
- A person with another email at the new provider cannot log in until the owner changes the users list.

**Why:** the owner keeps the Hub and its access settings when the company changes its login system.

**Alternative rejected:** one login provider for the whole life of a Hub. The owner would have to set up a new Hub.

**Risk:**
- **High:** the Hub trusts the emails of the new provider. If the provider confirms an email without checking it, somebody can become another user or the owner. The warning must say this.

### BE-98. Libraries for OAuth and OpenID Connect

**Status:** Accepted

**Decision:** `oidc-provider` for the tokens of the Hub, and `openid-client` for the login at OIDC providers.

**Checked in the documents and on npm (2026-12-29).** `oidc-provider` also passed a [prototype](../implementations/2026-12-29-1700-login-providers-plan.md). `openid-client` is not tested:
- `oidc-provider` 9.16.4 (MIT) is certified for OpenID Connect. It supports client registration, PKCE, tokens for one resource with their own lifetime, server metadata, revocation, own storage and Fastify.
- Its support for Client ID Metadata Documents is experimental, and can change in a minor version. The version must be fixed exactly.
- `openid-client` is at version 6.9.1 (MIT). The WorkOS documents use it too.

**Risk:**
- **Medium:** `oidc-provider` has one maintainer.

### BE-99. Console sessions are stored in the database of the Hub

**Status:** Accepted

**Decision:** `@fastify/session` manages the console sessions of every login provider, with a store in the Hub database. Every 10 minutes, the Hub checks the login at the provider, as in BE-93.

**Why:** the sealed sessions of the WorkOS SDK work only with WorkOS. With sessions in the database, the Hub can end all of them when the login provider changes (BE-97).

**Alternative rejected:** the refresh token of the login provider in an encrypted cookie. Two requests at the same time could use the same token, and the Hub could not end a session.

**Consequence:** everyone must log in to the console again after the update.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | Test `oidc-provider` in the Hub with Claude Code, Claude, Gemini and ClickUp Brain | BE-93, BE-98 |
| 3 | Test that WorkOS refuses the renewal for a disabled or deleted account. Keycloak 26.8.4 refuses it for a disabled and a deleted account | BE-93 |

## References

- [oidc-provider: features](https://github.com/panva/node-oidc-provider), [options](https://github.com/panva/node-oidc-provider/blob/main/docs/README.md)
- [MCP: authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [WorkOS: OAuth applications](https://workos.com/docs/authkit/connect/oauth), [ID token](https://workos.com/docs/reference/workos-connect/token/authorization-code-grant/id-token)
- [Keycloak: MCP guide](https://www.keycloak.org/securing-apps/mcp-authz-server)
