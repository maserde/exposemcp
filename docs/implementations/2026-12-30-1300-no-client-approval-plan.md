# Implementation plan: clients connect without approval

- **Date:** 2026-12-30 13:00 WIB
- **Status:** Accepted (2026-12-30)
- **Scope:** Hub, its API and the `hub` CLI. It is built before the [MCP group link](2026-12-30-1300-mcp-group-link-plan.md)
- **Related:** [BE-103](../requirements/2026-12-30-1300-backend-no-client-approval.md)

## Technical choices

- **Refusal:** the check runs after the provider login and before the consent page. It uses the same identity rules as `McpAuthorizer` (BE-65, BE-74), moved to one shared place. The check at every request stays.
- **Clients of the owner:** they get access when the owner clicks "Allow", never at a later request. So an MCP that the owner removed from a client does not come back by itself.
- **Module direction (ENG-18):** `modules/oauth` may not import users or credentials. `hub.ts` passes it the admission rules, which are in `modules/auto-approval`.
- **API v1 must not break (BE-30):** the status `pending`, `rememberApp` and `/api/v1/auto-approval` stay in the API. No client gets `pending` any more. `GET` says that auto-approval is always on. A request to turn it off or limit it gets 409 `auto_approval_always_on`, so nobody believes that a protection is active.
- **CLI:** `hub clients auto-approve` only explains the change. `hub clients approve` stays, to unblock a client.
- **Database:** migration `016_clients_without_approval` deletes waiting clients. They have no access and can connect again. It also drops the column `remember_app`, because redirect addresses alone decide if an app is remembered (BE-46). `rememberApp` stays in the API, but a request cannot change it.

## Phases

### A1: refuse people who are not on the list

- **Done when:** tests refuse such a person at the login and at a request with an old token, nothing is saved, and adding the person makes the next try work.

### A2: clients of the owner without approval

- **Done when:** the first connection works without a second try, a limited client keeps its limits, and a blocked client stays blocked.

### A3: consent page, CLI and documents

- Show the tools on the consent page. Remove the unused code of the waiting list and the switch.
- Update `README.md`, `manual/` and the [credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md). The release notes say that people who are not on the list lose access.
- WebStorm inspection (ENG-09), a security review, a test with a real Gemini account, and the result document.

## Risks

| Impact | Risk | Protection |
|---|---|---|
| **High** | A person who is not on the list gets access | The refusal tests of A1, and a check at every request |
| **Medium** | People who were approved by hand lose access after the update | The CLI lists them before the update, and the release notes explain it |
