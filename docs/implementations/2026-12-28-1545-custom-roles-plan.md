# Implementation plan: custom roles

- **Date:** 2026-12-28 15:45 WIB
- **Status:** Accepted (2026-12-28). All phases finished, see the [result](2026-12-28-1706-custom-roles-result.md)
- **Scope:** Hub API and `hub` CLI. The console pages are not included
- **Related:** BE-86 to BE-89 in [the decisions](../requirements/2026-12-28-1545-backend-custom-roles.md)

## Technical choices

- **Action per route:** each management route names its action, or "owner only", in its Fastify route `config`. One shared hook checks it. A management route without this value stops the start of the Hub.
- **Storage:** table `roles` (name, unique), table `role_actions`, and a nullable `role_id` in `users`. The list of actions is in one file in code, with a description for each action and what it includes. TypeScript refuses a route with an unknown action. `role_actions` saves the name as text without a database constraint on the values, so a new action needs no migration.
- **Session:** `GET /api/v1/session` keeps `role` as `owner` or `user`, so v1 of the API does not break. It gets two new fields: `customRole` (ID and name, or `null`) and `actions`.
- **Errors:** routes only for the owner keep 403 `owner_required`. Other management routes answer 403 `action_required` with the name of the action. A user without a custom role gets this new code there, instead of `owner_required`.
- **Assigning a role:** `PUT /api/v1/users/{id}/role` with `{ "roleId": "..." }`, or `null` for none. It is separate from `PATCH /api/v1/users/{id}`, so each route needs one action.
- **New import direction (agreed, ENG-18):** `modules/users` may import `modules/roles`.
- **Recent login:** every change of a role or its assignment needs it (`requireFreshLogin`).

## Phases

Every commit builds and passes (ENG-08). All phases are released together, so no version has roles without the limits of BE-87.

### R1: actions on routes

- Add the list of actions, the route `config` and the shared check. Only the owner has actions, so nobody can do more than before.
- Save the ID and email of the person in the audit log (BE-89).
- **Done when:** a test finds every management route automatically, and checks its action with the owner, a user and no login.

### R2: roles and their limits

- Migration `009_roles`, the module `modules/roles` with `/api/v1/roles`, and the assignment route.
- `readSession` reads the actions from the role at every request.
- The role limits of BE-87. The check of the saved role and the change are in one transaction.
- **Done when:** tests refuse each way to get more rights: own role, a role with a missing action, a person with more rights, and `owner`. The migration passes on SQLite and PostgreSQL.

### R3: limits for MCP tools

- One shared check in `modules/access-grants` that compares added access with the access of the person. Users, clients, API keys and MCP tool groups use it.
- Protect the clients of the owner.
- **Done when:** tests cover each of these: direct tools, MCP tool groups, "include future tools", a new API key, an edited MCP tool group, and approving or unblocking a client.

### R4: CLI and documentation

- `hub roles list`, `create`, `change` and `remove`, and `hub users role <email>`. The CLI shows the warning for `mcps.configure`.
- Update the glossary in `ENGINEERING.md` (Role, Action, Owner, User), the [credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md), `README.md` and `manual/`.
- WebStorm inspection of all changed files (ENG-09), a security review, and the result document.

## Risks

| Impact | Risk | Protection |
|---|---|---|
| **High** | A route has the wrong action | A test with the expected action of every route as literal text |
| **High** | A way to get more rights is missed | Tests for each path in R2 and R3, and a security review in R4 |
| **Medium** | A role changes while a request of that person runs | Only that one request finishes with the old rights |
| **Low** | A restored backup brings back an old role | Documented: check `hub roles list` and `hub users list` after a restore |
