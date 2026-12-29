# Result: login providers and tokens of the Hub

- **Date:** 2026-12-30 00:14 WIB
- **Status:** Built and tested, not released. The tests with real AI apps are open
- **Plan:** [2026-12-29-1700-login-providers-plan.md](2026-12-29-1700-login-providers-plan.md) (BE-93 to BE-99)

The Hub works with WorkOS, Keycloak or an own OpenID Connect backend. It issues the tokens for MCP clients itself, and the login provider only checks the person. An existing Hub can change its provider with `hub login-provider change`.

## Differences from the plan

- Keycloak uses login links instead of invitations (BE-95).
- The security review added the migration `015_login_confirmation`. It saves when the login provider last confirmed the email.

## Security review

- **High, fixed:** an app with an old login could be linked to a listed person who has the former email address of its user now. The Hub used the email from the last login of the app. Now the login provider must confirm the email after the person was added. If the saved answer is older, the Hub renews the login once at that moment.
- No other finding in the token service, the consent page, the check at the MCPs, the console login, the OIDC connection and the change of the provider.

## Behavior to know

- A successful check of the login provider is used again for 30 seconds. BE-93 asks for a check at each renewal, so the owner must decide about this difference.
- When the login provider cannot confirm the email of a newly added person, the app gets `503` and can try again.
- A restored backup can bring back app logins that ended later. Console sessions always end.

## Checks

- 696 tests passed and 0 failed, with PostgreSQL 17 and Keycloak 26.8.4. One PostgreSQL test is always skipped. `npm run check` passed.
- WebStorm (ENG-09): no error in the 101 changed files. Kept: older warnings about SQL without a data source, `http` addresses in tests and repeated code.

## Not verified

- Claude Code, Claude, Gemini and ClickUp Brain with a real Hub.
- A login in a real browser, and invitations with a real WorkOS account.
- The answer of WorkOS for a disabled or deleted account.
- The update of an existing Hub with real data.
