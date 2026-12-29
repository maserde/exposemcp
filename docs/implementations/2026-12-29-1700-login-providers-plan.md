# Implementation plan: login providers and tokens of the Hub

- **Date:** 2026-12-29 17:00 WIB
- **Status:** Accepted (2026-12-29). All phases are built, only the tests with real AI apps are open. See the [result](2026-12-30-0014-login-providers-result.md)
- **Scope:** Hub API, `hub` CLI and the consent page. Other console pages are not included
- **Related:** BE-93 to BE-99 in [the decisions](../requirements/2026-12-29-1640-backend-login-providers.md)

## Checked with a prototype (2026-12-29)

`oidc-provider` 9.16.4 ran inside Fastify with a simulated login provider and a scripted client:

| Check | Result |
|---|---|
| Registration, PKCE, login, consent, token for one MCP | Works. The token has the right `aud`, `sub` and `client_id`, and is valid for 600 seconds |
| Renewal while the account is active | Works, with a new refresh token |
| Renewal while the login provider is down | Refused. The same refresh token works again later |
| Renewal after the provider refused the account | Refused, and the grant stays ended |
| An unknown MCP address | Refused with `invalid_target` |
| A client that sends no scope | **Fails.** The Hub must add the default scopes |
| An app link such as `cursor://` without `application_type` | **Refused.** The Hub must treat it as a native app |

The renewal check is in `findAccount`, which the library calls before it issues a new token. Real AI apps were not tested.

## Technical choices

- **Login provider:** one interface in `integrations/` with login, login check, optional invitation and settings test. It has three implementations: `workos` (SDK), `oidc` (`openid-client`) and `keycloak` (the same as `oidc`, but without an invitation endpoint).
- **Token service:** module `modules/oauth`. The issuer is the public address of the Hub, and the routes are under `/oauth`. Only the hostname of the Hub offers them.
- **Storage:** migration `011_oauth` adds one table for the records of `oidc-provider`, with an index on the grant and on the end time. Token values are stored only as hashes. The signing key and the refresh tokens of the login provider are encrypted (BE-11).
- **Which provider a user ID belongs to (BE-97):** the Hub settings save the identity of the login provider. A change clears every saved user ID in the same transaction, so all saved IDs always belong to the current provider. `users.workos_user_id` becomes `users.login_user_id`.
- **Limits:** registrations are limited per address and in total, unused ones are deleted, and metadata of clients is read only from public `https://` addresses, with a time and size limit.
- **Settings:** `hub setup` gets `--provider workos|keycloak|oidc`, with `workos` as default, and `--issuer-url`. The released options stay.
- **Invitation endpoint of an own backend:** `POST` to a configured address with `{ "email", "loginUrl" }` and HTTP Basic with the client ID and secret, so there is no second secret. Any 2xx answer means `sent`.
- **New import directions (agreed, ENG-18):** `modules/oauth` may import `login`, `users`, `credentials` and `mcps`. `modules/mcp-endpoint`, `modules/me` and `modules/users` may import `modules/oauth`.

**Big O:** n token records (max 100k, assumed) | current: remote calls to WorkOS | options: scan records O(n), indexed lookup O(log n) | chosen: indexed lookup with one provider call for each renewal, because a tool call then needs no remote call. Expired records are deleted in small groups.

## Phases

Every commit builds and passes (ENG-08). All phases are released together.

### L1: one interface for the login provider

- Add the interface and its WorkOS implementation. Invitations and the settings test use it at once, L2 uses its login and login check. The console login changes in L4. No change for users, clients or the API.
- **Done when:** tests cover an active, a refused and an unreachable login check. All existing tests pass unchanged.

### L2: the token service

- `modules/oauth` with storage, signing key, registration, login, consent page, renewal check and limits. No MCP uses it yet.
- **Technical choices:**
  - A used refresh token works for 30 more seconds, because one app can run twice and renew at the same time. After that, using it ends the grant.
  - A login without the address of an MCP is refused, because its token would not belong to an MCP.
  - The library never keeps a browser session. Each authorization needs its own login and consent.
  - `http` redirect addresses are accepted only on the computer of the person.
- **Done when:** tests on SQLite and PostgreSQL cover every row of the prototype table, a refused consent, a used refresh token, two renewals at the same time, private metadata addresses and a restart of the Hub.

### L3: MCPs accept only tokens of the Hub

- Change the metadata documents and the check in `mcp-endpoint`. Disconnecting works only in the Hub (BE-75). Remove the token check, client list and MCP addresses of WorkOS.
- The update marks existing OAuth clients as disconnected (BE-96). A remembered app keeps its approval through BE-46.
- **Technical choices:**
  - Each access token names its grant. When the grant ends, the token stops working at once, not after 10 minutes.
  - The identity of a person is the one from their last login of this client. It is not read from the login provider at each request.
- **Done when:** a WorkOS token gets 401, and tests cover listed users, the owner, unlisted people, remembered apps, blocked clients and API keys.

### L4: console sessions of the Hub

- Sessions in the database through `@fastify/session` (BE-99), for every login provider. The Hub checks the login every 10 minutes.
- **Technical choices:**
  - A session ends 30 days after its last successful login check. Each login gets a new session ID, and the database stores only its hash.
  - If the login provider is down, the request gets 503 and the session stays. If it refuses the login, the session is deleted.
  - Logout deletes the session in the Hub first, so it also works while the login provider is down.
  - Restoring a backup deletes all console sessions, so an ended session cannot come back.
- **Done when:** the existing login tests pass with the new sessions, and tests cover a removed user, a disabled account, logout and a provider that is down.

### L5: OIDC providers

- The `oidc` provider, its settings, the CLI options, `link_only` and the invitation endpoint.
- **Technical choices:**
  - The first setup saves the name and the address of the login provider. Every other change of it is refused until L7.
  - The settings test does not check `claims_supported`: the standard allows an incomplete list, and Keycloak 26.8.4 does not name `email_verified` in it. The first login names a missing claim.
  - `auth_time` must not be earlier than the start of the login, with 60 seconds for different clocks.
  - The Hub asks for `offline_access` when the login provider offers it.
  - A login provider that is down gives 503 at the console login, also for WorkOS. Before, it was 502.
- **Done when:** the settings test names each missing item of BE-94, and the full flow passes with a local OIDC server.

### L6: Keycloak

- Tests with a real Keycloak in Docker. They run only when `TEST_KEYCLOAK_URL` is set. Invitations use the login link (BE-95).
- **Technical choices, tested with Keycloak 26.8.4:**
  - The console login sends `prompt=login`, because `max_age=0` alone accepts a Keycloak session that started in the same second.
  - The settings test also asks the login address without a person (`prompt=none`). Without it, a client with "Standard flow" turned off passed the test.
  - The client in Keycloak needs client authentication, "Standard flow", PKCE `S256`, the redirect address `<Hub>/auth/callback` and the logout address `<Hub>`. The Hub needs no admin role.
- **Done when:** setup, login, renewal, a disabled account, logout and the login link pass with a real Keycloak in Docker.

### L7: changing the login provider

- `hub login-provider change`, with the test, the warning, the confirmation and one transaction (BE-97).
- **Technical choices:**
  - The Hub must be stopped, so that a login in progress cannot save an old ID.
  - A new provider can use the same IDs as the old one. So the change deletes every saved ID of a person, also the OAuth clients with their approvals, and turns auto-approval off.
  - The owner confirms with the hostname of the Hub. Only a backup brings the old state back.
- **Done when:** tests cover failed settings, linking again, an old ID at the new provider, and an unverified email.

### L8: documentation and review

- `TEST_KEYCLOAK_URL` in `CONTRIBUTING.md` and the manual for development.
- `manual/`, `README.md`, the [credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md), and "Login provider" in the glossary of `ENGINEERING.md`.
- WebStorm inspection (ENG-09), a security review, a test with real AI apps, and the result document.

## Risks

| Impact | Risk | Protection |
|---|---|---|
| **High** | An error in the token service opens MCPs | Trusted library, tests in L2 and L3, security review in L8 before a release |
| **High** | A wrong link gives access to another person | Verified email only, one link for each entry, tests in L5 and L7 |
| **Medium** | A real AI app behaves differently from the prototype client | Test with real apps before the release |
| **Medium** | An older Hub cannot use the changed database | The automatic copy before the update (INF-03) |
