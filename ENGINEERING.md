# Engineering standards

This file is the only place for the engineering standards of ExposeMCP (ENG-21). It contains the rules that are true now. They are mandatory for every change, by every person and agent, also for a small fix, a test or a delegated task.

- **Existing code is not proof of a standard.** Some older code does not follow the newer ones yet. New code follows them. Do not rewrite old code in passing (ENG-13).
- **If a standard does not fit your case,** ask the owner. Do not make your own exception.
- **IDs:** `ENG` is a standard of this file. `BE`, `FE` and `INF` are decisions in [docs/requirements/](docs/requirements/).

| Before you | Read |
|---|---|
| Write any code | [Principles](#principles), [Code](#code), [Errors and logs](#errors-and-logs) |
| Add a file, a folder or an import | [Structure and imports](#structure-and-imports) |
| Choose a name | [Names](#names) |
| Add or change a route | [REST API](#rest-api) |
| Commit, or finish a phase | [Tests, commits and inspection](#tests-commits-and-inspection) |
| Add or change a standard | [How this file changes](#how-this-file-changes) |

## Principles

### ENG-01. Keep code simple, small and readable

- **KISS:** choose the simplest solution that meets the current requirement. Do not add options, layers or abstractions for needs that do not exist yet.
- **DRY:** each rule or piece of knowledge has one place in the code. Look for existing code before you write new code.
- **Readable before short:** clear names and small functions with one purpose. Do not make code shorter if it becomes harder to understand.
- **When they conflict:** a little repeated code is better than a shared abstraction that makes both places harder to read. Code that only looks similar is not duplication.

### ENG-02. Look for an existing library or SDK first

Build something yourself only when it is necessary. The order of choice is:

1. Code that already exists in this project
2. A feature built into Node.js or the framework
3. An official SDK from the vendor
4. A trusted library
5. Our own code, with the reason written in the decision record or pull request

A library is trusted when it is actively maintained and widely used, has no known serious security problem that is not fixed, has a licence that fits this project, and solves a real part of the problem. A few simple lines do not need a library.

Check the current version and documentation. Do not rely on memory. Pin versions with the lockfile.

### ENG-03. Never write our own security code

Encryption, hashing, signatures, tokens, random values, login, sessions and input validation use trusted libraries.

- Do not design cryptography or a login protocol. Use a known standard through a library that supports it.
- If no trusted library fits, stop and ask the owner.
- Our own code only decides policy, such as which credential can use which tool.

**Why:** small mistakes in security code are easy to make and hard to notice.

### ENG-13. A refactoring needs a reason in the code

A refactoring solves a problem that can be shown in the code. It is the smallest change that solves it, and it does not change what users, clients and stored data see.

- **KISS, DRY and YAGNI:** first remove work, then think about a cache or a new layer. One rule has one owner. Similar code with different reasons to change stays separate.
- **SOLID and separation of concerns:** split code only when it has different reasons to change, or when a detail of storage or a vendor decides a business rule.
- **Performance:** compare the cost before and after with the same data. Without a measurement, nobody claims that something is faster.
- **When two principles conflict:** correct and compatible behavior comes first. If both ways are equally good, the current code stays.

### INF-06. Everything in this repository is public

Never write secrets, real hostnames, personal data, or details about the owner's own machine, accounts or current setup into code, documents or commit messages. Write the general finding instead. The complete decision is in [infrastructure-public-project](docs/requirements/2026-12-26-0430-infrastructure-public-project.md).

## Structure and imports

### ENG-06. One repository with npm workspaces

All parts are npm workspaces in `packages/`: `hub`, `relay`, `shared` and `dummy-mcp` (only for tests). Code that the Hub and the Relay both need is in `shared`.

### ENG-18. The Hub is organized in feature modules

The Hub is one program that is divided into feature modules. Each feature has its own folder in `packages/hub/src/modules/`, with all its layers inside. Routes call services, and services call repositories.

```text
modules/users/
  user-routes.ts         HTTP only: checks the input and calls the service
  user-schemas.ts        response shapes that another module or the CLI uses
  user-service.ts        rules, no SQL
  user-repository.ts     SQL only
  users-errors.ts        errors of this module (ENG-14)
  users-constants.ts     log events, limits and paths of this module (ENG-14)
  user.test.ts           tests are next to the code
```

- Only repositories contain queries. A repository is in the module of its feature, not in `db/`.
- `http/` contains only tools for all features and imports no feature. The registration of routes is in `server/`.
- Clients for other systems are in `integrations/`.
- A split never divides a database transaction.

**Which folder may import which:**

| Folder | May import |
|---|---|
| `hub.ts`, `main.ts` | Everything |
| `server/` | Modules, `integrations/` and the base parts |
| `cli/`, `setup/` | Modules, `integrations/` and the base parts. `cli/` also uses `setup/` |
| `modules/` | Other modules without a cycle, `integrations/` and the base parts |
| `integrations/` | The base parts, never a module |
| Base parts: `http/`, `db/`, `audit/`, `identity/`, `settings/` | Only other base parts, without a cycle |

- Imports of types count too. The rules do not apply to tests.
- `paths.ts` and `hub-constants.ts` import no other folder, so every folder may use them.
- `npm run check` refuses an import in a wrong direction. The exact list, also for each module, is in [`biome-import-rules.json`](biome-import-rules.json).
- If a rule stops your import, change the design first. Ask the owner before you allow a new direction.

[CONTRIBUTING.md](CONTRIBUTING.md#add-a-hub-feature) shows the steps to add a feature.

### ENG-19. Imports from other folders use the name of the package

The name of a package stands for its `src` folder. A file in the same folder is imported with `./`.

```ts
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { mcpErrors } from './mcps-errors.ts';
```

- Never write `../http/problem.ts` or `./http/problem.ts`, also not in tests.
- Do not add another alias, such as `@/`, `#src/` or `paths` in `tsconfig.json`, because Node runs the code directly.
- Each `package.json` has the line `"./*": "./src/*"` in `exports`. A new package needs it too.
- Between packages, code imports only the main file of `@exposemcp/shared`. The Hub never imports the Relay, and the Relay never imports the Hub. Tests may do it.
- Paths of files that are not imports, such as `new URL('../main.ts', import.meta.url)`, stay relative.

## Names

### ENG-04. Learn the existing names and shapes before adding new ones

Names, terms, and request and response shapes are the same across the whole project.

- One thing has one name in the code, database, API, CLI, console and documents.
- Before you decide a name or a shape, read the code for the same resource, then for similar resources, and reuse what is there. Extend a schema if a field is missing. Do not create a second shape for the same thing.
- Shared schemas are defined once. TypeScript types are derived from them.
- If the existing code is inconsistent or conflicts with a decision, tell the owner. Do not add a third variant.

### ENG-11. The project is called ExposeMCP

The name is **ExposeMCP** in texts and `exposemcp` in code, packages and paths. The description is "a self-hosted MCP gateway to reach private MCP servers safely over the internet". Older documents say "MCP platform".

### ENG-17. The web interface of the Hub is called "console"

- Do not call it "dashboard". That word stays correct for the website of another product, such as the WorkOS dashboard. In older documents, "dashboard" means the console.
- In log messages and code, "console" never means the terminal. Use "terminal" or "CLI" for that.

### Glossary

Use these terms. Add a term here when a new concept appears.

| Term | Meaning | Do not use |
|---|---|---|
| **Hub** | The public service | server, gateway |
| **Relay** | The private service next to the MCPs | agent, node, worker |
| **MCP** | One MCP server that a Relay offers | service, integration |
| **Tool** | One function of an MCP | action, command |
| **Client** | An app that calls MCPs, such as Claude | consumer, user, grant |
| **Owner** | The person who manages the Hub | admin, user |
| **User** | A person on the list, who can log in and whose clients get access without waiting (BE-60, BE-65) | allowed user, member |
| **Console** | The web interface of the Hub, for the owner and for users (ENG-17) | dashboard, platform, admin panel |
| **Role** | `owner` or `user`: what a person can do in the console (BE-65) | permission, access group |
| **Access group** | A named set of MCPs and tools for users and API keys (BE-62) | role, team, user group |
| **Credential** | What a client uses to get access: an OAuth grant or an API key | token (for the general term) |
| **API key** | A credential for scripts | static token, access key |
| **Integration** | WorkOS, Cloudflare or Loki | provider, connector |
| **Management level** | What a Relay lets the Hub change in its MCPs: `off`, `url` or `all` (BE-79) | permission, mode, trust level |
| **Pair / unpair** | Connect a Relay to the Hub, or remove it | register, link |
| **Expose / hide** | Make an MCP public, or private again | publish, enable |
| **Uninstall** | Take an MCP out of the configuration of its Relay. Its record in the Hub stays (BE-84) | delete |
| **Remove** (an MCP) | Forget the record of an MCP in the Hub, after its Relay no longer offers it (BE-84) | delete |
| **Approve** | Allow a new client | accept, confirm |
| **Invite** | Ask WorkOS to send the invitation email to a user (BE-77) | add, allow |
| **Disconnect** | A user ends the login of their own client. It can connect again with a new login (BE-75) | revoke, block |

## REST API

The Hub API follows REST conventions (BE-30). This does not apply to the MCP endpoint, the Relay WebSocket connection or the OAuth discovery documents. They follow their own protocols.

| Topic | Rule | Example |
|---|---|---|
| Base path | Versioned | `/api/v1` |
| Resources | Plural nouns in kebab-case, no verbs | `/api/v1/api-keys` |
| Methods | `GET` reads, `POST` creates, `PATCH` changes part, `PUT` replaces, `DELETE` removes | `DELETE /api/v1/api-keys/{id}` |
| State changes | Change the resource, not a custom action | `PATCH /api/v1/mcps/{id}` with `{ "exposed": true }` |
| Nesting | One level at most | `/api/v1/mcps/{id}/tools` |
| JSON fields | camelCase, times in UTC ISO 8601 | `"createdAt": "2026-12-25T11:40:00Z"` |
| Lists | Cursor pagination with a maximum page size, filters in the query | `?limit=50&cursor=...&status=online` |
| Errors | Problem Details (RFC 9457) for all errors | `application/problem+json` |

| Code | Used when |
|---|---|
| 200, 201, 204 | Success, created (with a `Location` header), success without content |
| 202 | Accepted, but still running, for example the steps to expose an MCP (BE-18) |
| 400, 422 | The request cannot be read, or its values are not valid |
| 401, 403, 404 | Not logged in, not allowed, not found |
| 409 | Conflict with the current state, for example a duplicate name |
| 429 | Too many requests |
| 502, 503 | Cloudflare, WorkOS or a Relay failed or is not reachable |

- Every route has a schema for its input and output. Fastify validates it, and the OpenAPI document is generated from it.
- Secrets are never returned (BE-11). An API key is returned only once, when it is created (BE-09).
- Error messages do not contain internal details. The real error goes to the log.
- The API uses the login session in a secure cookie, with protection against cross-site requests. It does not accept MCP API keys.
- A breaking change needs a new version. Adding an optional field does not.
- The CLI calls the API of the running Hub over a local socket (BE-43).

### Base shapes (ENG-04)

A resource has the same shape in a list, a single read, a create and an update response. It is returned directly:

```json
{
  "id": "mcp_01",
  "name": "grafana",
  "relayId": "rly_01",
  "exposed": true,
  "status": "online",
  "createdAt": "2026-12-25T11:40:00Z",
  "updatedAt": "2026-12-25T11:40:00Z"
}
```

A list:

```json
{ "items": [], "nextCursor": null }
```

An error:

```json
{
  "type": "about:blank",
  "title": "Validation failed",
  "status": 422,
  "code": "validation_failed",
  "detail": "One or more fields are not valid.",
  "errors": [{ "field": "expiresAt", "message": "Must be in the future." }],
  "requestId": "..."
}
```

- `id` is always text. References to another resource end in `Id`.
- Times end in `At`. Yes/no fields have no prefix, such as `exposed`.
- Fixed values, such as `status` and `code`, are lowercase with underscores.
- An empty value is `null`. The field is not left out.
- The same field has the same name, type and meaning in every response.

## Code

### ENG-12. Named values, written types and descriptions

- **Named values:** a text or number with a business, technical or protocol meaning has a name, with its unit when it has one. The name is in the errors or constants file of its domain (ENG-14).
- **Written types:** parameters and return values have a written type. Structured data has a named type that says what it is, such as `CreateApiKeyInput`.
- **Descriptions:** each named function and method has one short sentence that says what it does, also private ones. Comments inside a function only explain a reason that the code cannot show.

| Value | Name? | Example |
|---|---|---|
| Its meaning is not clear from the value itself | Yes | `4` becomes `MIN_VARIABLE_SECRET_CHARS` |
| It is used in more than one place and must stay the same | Yes, one name | the path between Hub and Relay |
| A limit, time, size, file right or code of another system | Yes | `RETRY_LIMIT`, `'23505'` |
| An error code, error message or log event, also when it is used once | Yes (ENG-14) | `credential_not_found` |
| Text that TypeScript checks against a named type, and standard HTTP numbers | No | `status === 'active'`, `404` |
| Other text that explains itself and is used once | No | a help text of the CLI |

A name that only repeats the value, such as `ERROR_LEVEL = 'error'`, is not allowed.

**Exceptions:**
- Small inline callbacks, such as `users.map((user) => user.id)`, need no written types. Named functions, methods and exported functions always need them.
- Tests need no descriptions, because their title says what they check. Shared test helpers in the `testing/` folders need them.

### ENG-20. Complex conditions are split into named variables

A complex condition is split into variables whose names say what each part means. The condition then reads like a sentence.

Not like this:

```ts
if (
  current.managementLevel !== 'all' &&
  ((action !== 'add' && !urlEntrySchema.safeParse(raw).success) ||
    (writesEntry && isObject(newEntry) && Object.hasOwn(newEntry, 'command')))
) {
```

But like this:

```ts
const canManageCommands = current.managementLevel === 'all';
const isExistingEntryUrl = urlEntrySchema.safeParse(raw).success;
const touchesNonUrlEntry = action !== 'add' && !isExistingEntryUrl;
const writesCommand = isObject(newEntry) && Object.hasOwn(newEntry, 'command');
if (!canManageCommands && (touchesNonUrlEntry || writesCommand)) {
```

- A condition is complex when it mixes `&&` and `||` with comparisons or calls that have no name, or when it has so many parts that a reader must stop to understand it.
- The name says the meaning, not the comparison: `canManageCommands`, not `levelIsAll`. It starts with a word such as `is`, `has`, `can`, `needs`, `touches` or `writes`. Prefer a positive name.
- A part that is needed in more than one place is a function with a name.
- A short list of simple checks with only `&&` or only `||` can stay as it is.
- A variable is always calculated, but the right side of `&&` and `||` is not. If a part has an effect, is slow, or can fail when an earlier part is false, keep the order with an earlier `return` or a function.

**Why:** many conditions decide about security, such as what the Hub may change on a Relay. A mistake in them must be easy to see in a review.

### ENG-15. Class members use the TypeScript modifiers

- Private members use the keyword `private`, not `#name`. `protected` is used only when a subclass needs the member. `public` is not written.
- `private` is checked only by TypeScript, so private values are visible when an object is logged or changed to JSON. Never log or send an object of a class as a whole, only named fields of it.
- Parameter properties, such as `constructor(private db: Database)`, are not possible, because Node runs the code without a build step. Declare and assign the fields.

### ENG-16. TypeScript rules

| Rule | Checked by |
|---|---|
| `private` instead of `#name`, and no written `public` (ENG-15) | Biome |
| A private field that never gets a new value is `readonly` | Biome |
| `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch` and `noUncheckedSideEffectImports` are on | TypeScript |
| Data from outside, such as a request, a file, a token or an answer of a vendor, is checked before it gets a type | Review |
| No `any` outside of tests | Biome |
| `!` is used only if the value cannot be missing | Review |
| A forced cast (`as unknown as`) needs a reason, such as a type of a library | Review |
| `interface` for objects, `type` for unions and types that are derived from others | Review |

## Errors and logs

### ENG-14. Error codes, messages and log events are in one place per domain

They are never written inside the logic. In the Hub, a domain is a module in `src/modules/`, a client in `src/integrations/`, or another folder directly in `src/`. In the other packages, a domain is a folder in `src/`.

| File in the domain folder | Contains |
|---|---|
| `<domain>-errors.ts` | Every error of the domain: status, code and message together, as one named function per error |
| `<domain>-constants.ts` | Log events with their message, and limits, times and sizes with their unit, in named groups |

```ts
// modules/credentials/credentials-errors.ts
export const credentialErrors = {
  /** No credential has this ID. */
  credentialNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'credential_not_found', `There is no credential with the ID "${id}".`),
};

// The logic
throw credentialErrors.credentialNotFound(id);
```

- Create a file only when the domain has such values. There is no file for all domains together.
- An error or event has one owner. Another domain imports it from there. What the Hub and the Relay both need is in `packages/shared`.
- The same code with a different message is a separate function in the same group, because the reason is different.
- These stay in the logic: words that TypeScript checks against a named type, standard HTTP numbers, SQL, and the help texts of the CLI commands.
- Codes, messages and events do not change when they move.
- The name of the function says what happened, so the reader does not need to open the second file.

### ENG-05. Code must be easy to debug

A developer who did not write the code can find out from the logs what went wrong, where and why. A feature is not finished until its start, result and failures are logged.

- Never catch an error without handling or logging it.
- Log the real cause: the actual message, type and provider code. Never replace it with a general message.
- An error log says what was tried, what failed and with which IDs. It is logged once, where it is handled, not in every layer.
- Every log line of a flow contains its `requestId`, in the Hub and in the Relay. Every error response contains it too.
- The fields have the same names everywhere: `time`, `level`, `service`, `event`, `requestId`, `relayId`, `mcp`, `durationMs`, `message` and `error`.
- Levels: `error` needs attention, `warn` is unusual but handled, `info` is a normal step, `debug` is off by default.
- Never log secrets, tokens or tool results.
- Logging never breaks a feature. If Loki is slow or down, calls continue.
- Test at least one failure of each flow, and check that the log explains it.

Where the logs go is decided in [backend-observability](docs/requirements/2026-12-25-1848-backend-observability.md) and the decisions that it links.

## Tests, commits and inspection

### ENG-07. Tests use the test runner of Node.js

- Use `node:test` and `node:assert`.
- Every bug fix has a test that fails without the fix.
- Write all expected values, such as codes, messages, limits and paths, as plain values. A test that uses the constant of the code cannot find a wrong constant.
- Database code is tested on SQLite and PostgreSQL (BE-31). Set `TEST_POSTGRES_URL` to a test database, otherwise the PostgreSQL tests are skipped.

### ENG-08. Commit in phases, and only finished work

- Work is committed in small steps that follow the order of their dependencies.
- A commit contains only finished work: it builds, and its tests pass at that commit.
- Code that needs another part is committed after that part, never before.
- Commit messages contain no AI attribution.

### ENG-10. Biome formats and checks all code

| Command | Does |
|---|---|
| `npm run format` | Formats the code and applies fixes |
| `npm run check` | Fails when types, formatting or lint rules are not right |

- Run both before every commit. Biome sets the style, not the author.
- Every `if`, `else` and loop has curly braces, and each statement is on its own line. Lines have at most 120 characters.
- A rule is turned off only in `biome.json` or with a comment that gives the reason.

### ENG-09. Inspect the code with WebStorm at the end of every phase

A phase is finished only after these steps, before the next phase starts:

1. Run the WebStorm inspection on every file that changed in the phase.
2. Fix the real findings. If a finding stays on purpose, write the reason in the phase result.
3. Read the changed code for problems that an inspection does not find: classes or functions with several purposes, repeated code, deep nesting, unclear names and unused options.
4. Run all tests again. The cleanup does not change behavior.

## How this file changes

### ENG-21. Engineering standards are only in this file

- **A new standard** gets the next `ENG` number and its own section under the topic where it fits. It contains the rules, and why. Write rejected alternatives and risks when there were any. It gets no document in `docs/requirements/`, and no summary in `AGENTS.md` or another file.
- **A changed standard** is changed in its section, so the text is always what is true now. It keeps its number.
- **A removed standard** loses its section. Its number is never used again.
- **Only the owner decides.** Add, change or remove a standard only after the owner agreed. A proposal stays in the conversation or in a plan until then.
- **Each of these changes** also gets a line in the history below, in the same commit. Git keeps the old text.

**Why:** the owner asked for it. The standards were spread over fifteen documents and summarized in `AGENTS.md`. A reader had to combine them, and some of the old text was no longer true.

**Risk (Low):** a changed section does not show its old text, as the decision records in `docs/requirements/` do. The history and Git show it.

### History

The linked documents have the original text, the rejected alternatives and the risks. They are not changed anymore. If one of them differs from this file, this file is right.

| Date | ID | Change |
|---|---|---|
| 2026-12-25 | ENG-01, ENG-02, ENG-03 | Added: [principles](docs/requirements/2026-12-25-1837-engineering-principles.md) |
| 2026-12-25 | BE-30 | Added: [REST API](docs/requirements/2026-12-25-1838-backend-rest-api.md) |
| 2026-12-25 | ENG-04 | Added: [consistent names and shapes](docs/requirements/2026-12-25-1840-engineering-consistency.md) |
| 2026-12-25 | ENG-05 | Added: [observability](docs/requirements/2026-12-25-1848-backend-observability.md) |
| 2026-12-25 | ENG-06, ENG-07, ENG-08 | Added: [repository, tests and commits](docs/requirements/2026-12-25-1917-engineering-repository.md) |
| 2026-12-25 | ENG-09 | Added: [code inspection](docs/requirements/2026-12-25-1953-engineering-code-inspection.md) |
| 2026-12-25 | ENG-10 | Added: [formatter and linter](docs/requirements/2026-12-25-1956-engineering-formatter-and-linter.md) |
| 2026-12-26 | ENG-04, ENG-06 | Changed by BE-53: [no Launcher and no host runner](docs/requirements/2026-12-26-0106-backend-relay-on-host.md) |
| 2026-12-26 | ENG-11 | Added: [project name](docs/requirements/2026-12-26-0330-engineering-project-name.md) |
| 2026-12-26 | ENG-12, ENG-13 | Added: [code quality](docs/requirements/2026-12-26-1909-engineering-code-quality.md) |
| 2026-12-26 | ENG-14 | Added, and changed ENG-12: [errors and messages](docs/requirements/2026-12-26-1929-engineering-errors-and-messages.md) |
| 2026-12-26 | ENG-15, ENG-16 | Added: [TypeScript conventions](docs/requirements/2026-12-26-2130-engineering-typescript-conventions.md) |
| 2026-12-26 | ENG-17 | Added, and changed ENG-04: [console](docs/requirements/2026-12-26-2330-engineering-console-name.md) |
| 2026-12-27 | ENG-18 | Added, and changed ENG-14: [project structure](docs/requirements/2026-12-27-0900-engineering-project-structure.md) |
| 2026-12-27 | ENG-19 | Added: [import alias](docs/requirements/2026-12-27-0943-engineering-import-alias.md) |
| 2026-12-27 | ENG-20 | Added: [readable conditions](docs/requirements/2026-12-27-1211-engineering-readable-conditions.md) |
| 2026-12-27 | ENG-21 | Added, with this file. The glossary of ENG-04 also got "Uninstall" and "Remove" (BE-84) |
