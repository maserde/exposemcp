# Result: login providers and tokens of the Hub

- **Date:** 2026-12-30 00:14 WIB
- **Status:** Built and tested, also with Gemini, WorkOS and a public Keycloak. Released with version 0.7.0
- **Plan:** [2026-12-29-1700-login-providers-plan.md](2026-12-29-1700-login-providers-plan.md) (BE-93 to BE-99)

The Hub works with WorkOS, Keycloak or an own OpenID Connect backend. It issues the tokens for MCP clients itself, and the login provider only checks the person. An existing Hub can change its provider with `hub login-provider change`.

## Differences from the plan

- Keycloak uses login links instead of invitations (BE-95).
- The security review added the migration `015_login_confirmation`. It saves when the login provider last confirmed the email.

## Security review

- **High, fixed:** an app with an old login could be linked to a listed person who has the former email address of its user now. The Hub used the email from the last login of the app. Now the login provider must confirm the email after the person was added. If the saved answer is older, the Hub renews the login once at that moment.
- No other finding in the token service, the consent page, the check at the MCPs, the console login, the OIDC connection and the change of the provider.

## Behavior to know

- When the login provider cannot confirm the email of a newly added person, the app gets `503` and can try again.
- A restored backup can bring back app logins that ended later. Console sessions always end.

## Checks

- 696 tests passed and 0 failed, with PostgreSQL 17 and Keycloak 26.8.4. One PostgreSQL test is always skipped. `npm run check` passed.
- WebStorm (ENG-09): no error in the 101 changed files. Kept: older warnings about SQL without a data source, `http` addresses in tests and repeated code.

## Live test

Gemini used a separate test Hub behind Cloudflare Tunnel, first with a WorkOS test environment, then with Keycloak 26.8.4.

| Check | WorkOS | Keycloak |
|---|---|---|
| Owner login in a real browser | Passed | Passed |
| Registration, login and consent of the app | Passed | Passed |
| A new app waits for approval, and is recognized when it registers again | Passed | Passed |
| Tool call, and another one after a renewal | Passed | Passed |
| The renewal is refused, and the app loses access | Deleted account | Disabled account |
| A person that the Hub does not know gets no access | Passed | Not tested |

- `hub login-provider change` from WorkOS to Keycloak refused a running Hub and a wrong hostname. Then it removed all logins and approvals, and kept the MCPs and addresses.
- An app login survived a restart and an update of the Hub.
- Fixed: Cloudflare hid the email on the consent page, because it rewrites emails in HTML. The page now shows the real email there.

## Not verified

- Claude Code, Claude and ClickUp Brain with a real Hub. Gemini is the sample for all apps. Claude Code differs most, because it uses a redirect address on the local computer.
- Invitations with a real WorkOS account.
- The update of an existing Hub with real data. With the images and invented data, the update from 0.6.0 kept users, links, roles, access and API keys, and disconnected the old app logins. Restoring the copy from before the update returned identical data to 0.6.0.
