# Engineering standards

Only place for ExposeMCP engineering standards (ENG-21), true now. Mandatory: every change, every person and agent, also small fixes, tests, delegated tasks.

- Existing code ≠ proof of a standard. New code follows standards. No rewriting old code in passing (ENG-13).
- Standard does not fit → ask owner. No own exceptions.
- `ENG` = standard here. `BE`, `FE`, `INF` = decisions in [docs/requirements/](docs/requirements/).

## Principles

### ENG-01. Keep code simple, small and readable

- KISS: simplest solution for current requirement. No options, layers, abstractions for future needs.
- DRY: each rule/knowledge in one place. Search existing code first.
- Readable > short: clear names, small single-purpose functions.
- Conflict: little repetition beats shared abstraction that hurts both places. Similar-looking code ≠ duplication.

### ENG-02. Look for an existing library or SDK first

Order: 1. existing project code, 2. Node.js/framework built-in, 3. official vendor SDK, 4. trusted library, 5. own code (reason in decision record or PR).

Trusted = actively maintained, widely used, no known unfixed serious security issue, fitting licence, solves a real part. Few simple lines need no library. Check current version and docs, not memory. Pin with lockfile.

### ENG-03. Never write our own security code

Encryption, hashing, signatures, tokens, random values, login, sessions, input validation: trusted libraries. No own cryptography or login protocol; use known standard via library. None fits → stop, ask owner. Own code only decides policy (which credential may use which tool).

### ENG-13. A refactoring needs a reason in the code

Solves a problem visible in code, smallest change, no visible change for users, clients, stored data.

- KISS/DRY/YAGNI: remove work before adding cache or layer. One rule, one owner. Similar code with different reasons to change stays separate.
- SOLID/separation: split only for different reasons to change, or when storage/vendor detail decides a business rule.
- No "faster" claim without measurement: same data, before and after.
- Principles conflict: correct and compatible behavior first. Equal → keep current code.

### INF-06. Everything in this repository is public

Never write secrets, real hostnames, personal data, or details of owner's machine, accounts, setup into code, docs, commit messages. Write general finding. [Full decision](docs/requirements/2026-12-26-0430-infrastructure-public-project.md).

## Structure and imports

### ENG-06. One repository with npm workspaces

npm workspaces in `packages/`: `hub`, `relay`, `shared`, `dummy-mcp` (tests only). Code needed by Hub and Relay → `shared`.

### ENG-18. The Hub is organized in feature modules

One program. Each feature: own folder in `packages/hub/src/modules/`, all layers inside. Routes → services → repositories. Files in `modules/users/`:

- `user-routes.ts`: HTTP only (check input, call service)
- `user-schemas.ts`: response shapes used by another module or CLI
- `user-service.ts`: rules, no SQL
- `user-repository.ts`: SQL only
- `users-errors.ts`, `users-constants.ts`: errors; log events, limits, paths (ENG-14)
- `user.test.ts`: tests next to code

Rules: queries only in repositories, located in feature module, not `db/`. `http/` = tools for all features, imports no feature. Route registration in `server/`. Clients for other systems in `integrations/`. A split never divides a database transaction.

| Folder | May import |
|---|---|
| `hub.ts`, `main.ts` | everything |
| `server/` | modules, `integrations/`, base parts |
| `cli/`, `setup/` | modules, `integrations/`, base parts; `cli/` also `setup/` |
| `modules/` | other modules (no cycle), `integrations/`, base parts |
| `integrations/` | base parts, never a module |
| base parts: `http/`, `db/`, `audit/`, `identity/`, `settings/` | only other base parts, no cycle |

- Type imports count. Rules do not apply to tests.
- `paths.ts`, `hub-constants.ts` import no other folder, so all may use them.
- `npm run check` refuses wrong direction; exact list, also per module: [`biome-import-rules.json`](biome-import-rules.json).
- Rule blocks your import → change design first. New direction needs owner OK.

Add a feature: [CONTRIBUTING.md](CONTRIBUTING.md#add-a-hub-feature).

### ENG-19. Imports from other folders use the name of the package

Package name = its `src` folder: `@exposemcp/hub/http/problem.ts`. Same folder: `./mcps-errors.ts`.

- Never `../http/problem.ts` or `./http/problem.ts`, also in tests.
- No other alias (`@/`, `#src/`, `paths` in `tsconfig.json`): Node runs code directly.
- Every `package.json`, also new ones: `"./*": "./src/*"` in `exports`.
- Between packages import only main file of `@exposemcp/shared`. Hub never imports Relay, Relay never imports Hub. Tests may.
- Non-import file paths, e.g. `new URL('../main.ts', import.meta.url)`, stay relative.

## Names

### ENG-04. Learn the existing names and shapes before adding new ones

Names, terms, request/response shapes identical project-wide.

- One thing, one name: code, database, API, CLI, console, docs.
- Before new name/shape: read code of same resource, then similar; reuse. Missing field → extend schema. No second shape.
- Shared schemas defined once; TypeScript types derived from them.
- Existing code inconsistent or against a decision → tell owner. No third variant.

### ENG-11. The project is called ExposeMCP

**ExposeMCP** in text, `exposemcp` in code, packages, paths. "a self-hosted MCP gateway to reach private MCP servers safely over the internet". Older docs: "MCP platform".

### ENG-17. The web interface of the Hub is called "console"

Not "dashboard" (only for other products, e.g. WorkOS dashboard; in older docs it means console). In logs and code "console" never means terminal: use "terminal" or "CLI".

### Glossary

Add new concepts here.

| Term | Meaning | Not |
|---|---|---|
| **Hub** | public service | server, gateway |
| **Relay** | private service next to MCPs | agent, node, worker |
| **MCP** | one MCP server a Relay offers | service, integration |
| **Tool** | one function of an MCP | action, command |
| **Client** | app that calls MCPs (e.g. Claude) | consumer, user, grant |
| **Owner** | one person with full Hub management access (BE-65, BE-86) | admin, user |
| **User** | listed person; only they and the owner can connect clients (BE-103), and they can have one custom role (BE-60, BE-65, BE-86) | allowed user, member |
| **Console** | Hub web interface for owner and users (ENG-17) | dashboard, platform, admin panel |
| **Login provider** | service that checks who a person is (WorkOS, Keycloak or an own OIDC backend) | identity provider, auth server, SSO |
| **Role** | built-in `owner` or `user`, or a custom set of Hub management actions (BE-65, BE-86) | permission, MCP tool group |
| **Action** | one right to read or change a part of the Hub (BE-88) | permission, tool |
| **MCP tool group** | named set of MCPs and tools for users, API keys and clients of the owner (BE-62, BE-90, BE-101) | role, team, user group |
| **MCP group link** | one public address for the tools of one MCP tool group (BE-100) | alias, bundle |
| **Prefix** | text before the first `_` in a tool name of an MCP group link (BE-100) | namespace, alias |
| **Credential** | what a client uses for access: OAuth grant or API key | token (as general term) |
| **API key** | credential for scripts | static token, access key |
| **Integration** | WorkOS, Cloudflare or Loki | provider, connector |
| **Management level** | what a Relay lets the Hub change in its MCPs: `off`, `url`, `all` (BE-79) | permission, mode, trust level |
| **Pair / unpair** | connect Relay to Hub / remove it | register, link |
| **Expose / hide** | make MCP public / private again | publish, enable |
| **Uninstall** | take MCP out of Relay configuration; Hub record stays (BE-84) | delete |
| **Remove** (an MCP) | forget Hub record after Relay no longer offers it (BE-84) | delete |
| **Invite** | ask WorkOS to send invitation email to a user (BE-77) | add, allow |
| **Disconnect** | user ends login of own client; can reconnect with new login (BE-75) | revoke, block |

## REST API

REST conventions (BE-30) for Hub API. Not for MCP endpoint, Relay WebSocket, OAuth discovery documents (own protocols).

- Base path versioned: `/api/v1`
- Resources: plural kebab-case nouns, no verbs: `/api/v1/api-keys`
- `GET` read, `POST` create, `PATCH` partial change, `PUT` replace, `DELETE` remove (`DELETE /api/v1/api-keys/{id}`)
- State change = change resource, no custom action: `PATCH /api/v1/mcps/{id}` `{ "exposed": true }`
- Max one nesting level: `/api/v1/mcps/{id}/tools`
- JSON camelCase; times UTC ISO 8601: `"2026-12-25T11:40:00Z"`
- Lists: cursor pagination, max page size, filters in query: `?limit=50&cursor=...&status=online`
- All errors: Problem Details (RFC 9457), `application/problem+json`

Status codes: 200, 201 (with `Location`), 204 success; 202 accepted, still running (e.g. exposing an MCP, BE-18); 400 unreadable, 422 invalid values; 401, 403, 404 not logged in / not allowed / not found; 409 state conflict (e.g. duplicate name); 429 too many requests; 502, 503 Cloudflare, WorkOS or Relay failed/unreachable.

- Every route has input and output schema; Fastify validates; OpenAPI generated from it.
- Secrets never returned (BE-11). API key returned once, at creation (BE-09).
- No internal details in error messages; real error goes to log.
- Auth: login session in secure cookie with cross-site request protection. MCP API keys not accepted.
- Breaking change → new version. New optional field is not breaking.
- CLI calls running Hub's API over local socket (BE-43).

### Base shapes (ENG-04)

Same resource shape in list, read, create, update responses, returned directly.

```json
{ "id": "mcp_01", "name": "grafana", "relayId": "rly_01", "exposed": true, "status": "online",
  "createdAt": "2026-12-25T11:40:00Z", "updatedAt": "2026-12-25T11:40:00Z" }
{ "items": [], "nextCursor": null }
{ "type": "about:blank", "title": "Validation failed", "status": 422, "code": "validation_failed",
  "detail": "One or more fields are not valid.",
  "errors": [{ "field": "expiresAt", "message": "Must be in the future." }], "requestId": "..." }
```

`id` always text; references end in `Id`; times end in `At`; yes/no fields have no prefix (`exposed`); fixed values (`status`, `code`) lowercase_underscore; empty = `null`, never omitted; same field = same name, type, meaning everywhere.

## Code

### ENG-12. Named values, written types and descriptions

- Named values: text/number with business, technical or protocol meaning gets a name (with unit), in domain's errors or constants file (ENG-14).
- Written types on parameters and return values. Structured data: named type saying what it is (`CreateApiKeyInput`).
- Each named function/method, also private: one-sentence description. Inner comments only explain reasons code cannot show.

Name it: meaning unclear from value (`4` → `MIN_VARIABLE_SECRET_CHARS`); used in several places and must match (Hub–Relay path); limit, time, size, file right, other system's code (`RETRY_LIMIT`, `'23505'`); error code, message, log event, even if used once (`credential_not_found`).
No name: text TypeScript checks against named type (`status === 'active'`); standard HTTP numbers (`404`); other self-explaining one-off text (CLI help). Never a name that only repeats the value (`ERROR_LEVEL = 'error'`).

Exceptions: small inline callbacks (`users.map((user) => user.id)`) need no types (named, method, exported functions always do). Tests need no descriptions (title says it); shared helpers in `testing/` do.

### ENG-20. Complex conditions are split into named variables

Complex = mixes `&&` and `||` with unnamed comparisons/calls, or so many parts that reader must stop. Split into variables so it reads like a sentence.

- Name = meaning, not comparison (`canManageCommands`, not `levelIsAll`); starts `is`, `has`, `can`, `needs`, `touches`, `writes`...; prefer positive.
- Part needed in several places → named function.
- Short list with only `&&` or only `||` may stay.
- Variables are always evaluated, `&&`/`||` short-circuit: if part has effect, is slow, or can fail when earlier part is false, keep order with early `return` or function.

### ENG-15. Class members use the TypeScript modifiers

- `private`, not `#name`. `protected` only if subclass needs it. `public` not written.
- `private` is TypeScript-only, values show when logged or JSON-serialized: never log/send a class object whole, only named fields.
- No parameter properties (`constructor(private db: Database)`): no build step. Declare and assign fields.

### ENG-16. TypeScript rules

- Biome: `private` not `#name`, no `public` (ENG-15); private never-reassigned field is `readonly`; no `any` outside tests.
- tsc: `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUncheckedSideEffectImports` on.
- Review: outside data (request, file, token, vendor answer) checked before typed; `!` only if value cannot be missing; `as unknown as` needs reason (e.g. library type); `interface` for objects, `type` for unions and derived types.

## Errors and logs

### ENG-14. Error codes, messages and log events are in one place per domain

Never inside logic. Domain: in Hub a module in `src/modules/`, client in `src/integrations/`, or other folder directly in `src/`; other packages: folder in `src/`.

- `<domain>-errors.ts`: all errors, each one named function with status, code, message together, grouped in an object (`throw credentialErrors.credentialNotFound(id);` returns `HttpProblem`).
- `<domain>-constants.ts`: log events with message; limits, times, sizes with unit; named groups.
- Create only if domain has such values. No global file.
- One owner per error/event, others import it. Shared by Hub and Relay → `packages/shared`.
- Same code, different message = separate function in same group.
- Stays in logic: words TypeScript checks against named type, standard HTTP numbers, SQL, CLI help texts.
- Codes, messages, events unchanged when moved.
- Function name says what happened.

### ENG-05. Code must be easy to debug

Outsider must learn from logs what failed, where, why. Feature unfinished until start, result, failures are logged.

- Never catch without handling or logging.
- Log real cause (message, type, provider code), never a generic replacement.
- Error log: what was tried, what failed, which IDs. Once, where handled, not every layer.
- `requestId` in every log line of a flow (Hub and Relay) and every error response.
- Field names: `time`, `level`, `service`, `event`, `requestId`, `relayId`, `mcp`, `durationMs`, `message`, `error`.
- Levels: `error` needs attention; `warn` unusual but handled; `info` normal step; `debug` off by default.
- Never log secrets, tokens, tool results.
- Logging never breaks a feature; calls continue if Loki slow/down.
- Test ≥1 failure per flow; check log explains it.

Log destinations: [backend-observability](docs/requirements/2026-12-25-1848-backend-observability.md) and linked decisions.

## Tests, commits and inspection

### ENG-07. Tests use the test runner of Node.js

- `node:test`, `node:assert`.
- Every bug fix has a test that fails without it.
- Expected values (codes, messages, limits, paths) as literals, never code constants.
- DB code tested on SQLite and PostgreSQL (BE-31); set `TEST_POSTGRES_URL` to test database, else PostgreSQL tests skip.
- Set `TEST_KEYCLOAK_URL` to a temporary Keycloak server, else Keycloak tests skip.

### ENG-08. Commit in phases, and only finished work

Small steps in dependency order. Commit only finished work (builds, tests pass at it). Dependent code after what it needs. No AI attribution in messages.

### ENG-10. Biome formats and checks all code

- Before every commit: `npm run format` (fixes), `npm run check` (types, format, lint, documents). Biome sets style.
- Braces on every `if`/`else`/loop, one statement per line, ≤120 characters.
- Disable rule only in `biome.json` or with comment giving reason.

### ENG-09. Inspect the code with WebStorm at the end of every phase

Phase finished only after:

1. WebStorm inspection on every changed file.
2. Fix real findings; reason in phase result for any kept.
3. Read changes for what inspection misses: multi-purpose classes/functions, repetition, deep nesting, unclear names, unused options.
4. All tests again; cleanup changes no behavior.

## How this file changes

### ENG-21. Engineering standards are only in this file

- New: next `ENG` number, own section under fitting topic. No document in `docs/requirements/`, no summary in `AGENTS.md` or elsewhere.
- Changed: edit its section (always current truth), keep number.
- Removed: delete section; number never reused.
- Only owner decides. Until agreed, proposal stays in conversation or plan.
- Same commit: history line, and reasons (with rejected alternatives, risks) and examples, in [background](docs/concepts/2026-12-27-1954-engineering-standards-background.md). Rules never go there.
