# AGENTS.md

Guide for AI agents working on this project. This file is the single source of rules: `CLAUDE.md` only imports it.

## What this project is

**ExposeMCP** is a self-hosted MCP gateway to reach private MCP servers safely over the internet. In code, packages and paths the name is `exposemcp` (ENG-11). It has two parts:

- **Hub:** the public service. It owns the console (the web interface), authentication, exposure and access control.
- **Relay:** the private service that runs next to the MCPs. It owns MCP configuration and MCP secrets.

The code is in `packages/`: `hub` (runs in Docker), `relay` (a normal program on the host that starts the MCPs directly, BE-53), `shared` (used by both) and `dummy-mcp` (only for tests). Node runs the TypeScript directly, without a build step. Only the Relay is also built into one file for npm, with `npm run build -w @exposemcp/relay` (BE-54). Format a change with `npm run format`, and check it with `npm run check` and `npm test`. The newest result document in `docs/implementations/` shows what is finished.

## Engineering standards

**These are mandatory for every change, by every agent, also for a small fix, a test or a delegated task.** The list is a summary. Before you write code, read the linked document of each standard that your change touches: it has the exact rules, exceptions and examples. The first three are in [docs/requirements/2026-12-25-1837-engineering-principles.md](docs/requirements/2026-12-25-1837-engineering-principles.md).

- **Existing code is not proof of a standard.** Some older code does not follow the newer ones yet, and changes in the phases of [the refactoring plan](docs/implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md). New code follows the standards. Do not rewrite old code in passing.
- **If you delegate work,** tell the other agent to read this file and the documents for its task, and check the result against them yourself.
- **If a standard does not fit your case,** ask the user. Do not make your own exception.

### How to write code

- **Simple and small (ENG-01):** follow KISS and DRY. Keep code readable, reusable and maintainable. Do not build for needs that do not exist yet.
- **Library first (ENG-02):** before you build something, look for existing project code, a built-in feature, an official SDK or a trusted library, in this order. Write your own only when necessary, and record why.
- **No own security code (ENG-03):** use trusted libraries for encryption, hashing, signatures, tokens, login, sessions and input validation. If none fits, ask the user.
- **REST API (BE-30):** the API for the frontend follows REST conventions. Read [docs/requirements/2026-12-25-1838-backend-rest-api.md](docs/requirements/2026-12-25-1838-backend-rest-api.md) before you add or change a route.
- **Project structure (ENG-18):** the Hub is organized in feature modules. A new feature gets its own folder in `packages/hub/src/modules/`, with its routes, service, repository, errors, constants and tests. Routes call services, services call repositories, and only repositories contain queries. `http/` contains only tools for all features and imports no feature. Clients for other systems are in `integrations/` and never import a module. `npm run check` refuses imports in a wrong direction, with the rules in `biome-import-rules.json`. If a rule stops your import, change the design first, and ask the user before you allow a new direction. [CONTRIBUTING.md](CONTRIBUTING.md) shows the steps for a new feature. Details: [docs/requirements/2026-12-27-0900-engineering-project-structure.md](docs/requirements/2026-12-27-0900-engineering-project-structure.md).
- **Import alias (ENG-19):** each package has its own name as the alias for its `src` folder. Import a file from another folder with `@exposemcp/<package>/<path>.ts`, such as `@exposemcp/hub/http/problem.ts`, also in tests. Use `./` only for a file in the same folder. Never write `../http/problem.ts` or `./http/problem.ts`, and do not add another alias, such as `@/`, `#src/` or `paths` in `tsconfig.json`, because Node runs the code directly. Outside of tests, the only other project package that code imports is `@exposemcp/shared`, through its main file. A new package needs `"./*": "./src/*"` in the `exports` of its `package.json`. `npm run check` refuses wrong imports. Details: [docs/requirements/2026-12-27-0943-engineering-import-alias.md](docs/requirements/2026-12-27-0943-engineering-import-alias.md).
- **Consistent names and shapes (ENG-04):** before you decide a name, or a request or response shape, read the existing code for the same or similar resources and reuse it. Use the terms and base shapes in [docs/requirements/2026-12-25-1840-engineering-consistency.md](docs/requirements/2026-12-25-1840-engineering-consistency.md). If the existing code is inconsistent, tell the user. The web interface of the Hub is called "console", not "dashboard" ([ENG-17](docs/requirements/2026-12-26-2330-engineering-console-name.md)).
- **Named values, written types, descriptions (ENG-12):** a value with a meaning, limit, time or size has a name with its unit. Parameters and return values have written, named types. Biome reports a missing return type. Each named function has one sentence that says what it does. Small inline callbacks need no written types, and tests need no descriptions, but shared test helpers do. Which values need no name: [docs/requirements/2026-12-26-1909-engineering-code-quality.md](docs/requirements/2026-12-26-1909-engineering-code-quality.md).
- **Readable conditions (ENG-20):** split a complex condition into variables whose names say what each part means, such as `if (!canManageCommands && (touchesNonUrlEntry || writesCommand))`. A condition is complex when it mixes `&&` and `||` with unnamed comparisons or calls, or has too many parts to read at once. A short list of simple checks can stay. Keep the order when a part has an effect or can fail. Details: [docs/requirements/2026-12-27-1211-engineering-readable-conditions.md](docs/requirements/2026-12-27-1211-engineering-readable-conditions.md).
- **Errors, messages and log events per domain (ENG-14):** they are never written inside the logic. They are in `<domain>-errors.ts` and `<domain>-constants.ts` of their domain folder, and each has one owner. Read [docs/requirements/2026-12-26-1929-engineering-errors-and-messages.md](docs/requirements/2026-12-26-1929-engineering-errors-and-messages.md) before you add one.
- **TypeScript class members (ENG-15):** use `private`, not `#name`. Use `protected` only when a subclass needs the member, and do not write `public`. Never log or send a whole object of a class, because its private values are visible. Biome reports `#name` and `public`. Details: [docs/requirements/2026-12-26-2130-engineering-typescript-conventions.md](docs/requirements/2026-12-26-2130-engineering-typescript-conventions.md).
- **TypeScript rules (ENG-16):** a private field that never gets a new value is `readonly`. Check data from outside before it gets a type. No `any` outside of tests, `!` only if the value cannot be missing, and a forced cast (`as unknown as`) needs a reason. `interface` for objects, `type` for unions and derived types. It is in the same document as ENG-15.
- **Easy to debug (ENG-05):** a developer who did not write the code must be able to find a problem from the logs. Log the start, result and real cause of failures for every flow, with the `requestId`. Never log secrets. Read [docs/requirements/2026-12-25-1848-backend-observability.md](docs/requirements/2026-12-25-1848-backend-observability.md).
- **Public repository (INF-06):** everything here is public. Never write secrets, real hostnames, personal data, or details about the owner's own machine and accounts into code, documents or commit messages.

### How to change, test and commit

- **A refactoring needs a reason (ENG-13):** solve a problem that you can show in the code, with the smallest change, and keep what users, clients and stored data see. Do not claim that something is faster without a measurement. It is in the same document as ENG-12.
- **Tests (ENG-07):** use `node:test` and `node:assert`. Every bug fix has a test that fails without the fix. Tests write all expected values, such as codes, messages, limits and paths, as plain values and not with the constant of the code (ENG-12, ENG-14). Database code is tested on SQLite and PostgreSQL (BE-31): set `TEST_POSTGRES_URL` to a test database, otherwise the PostgreSQL tests are skipped.
- **Repository and commits (ENG-06, ENG-08):** code that the Hub and the Relay share is in `packages/shared`. A commit contains only finished work that builds and passes its tests, and its message has no AI attribution. Details: [docs/requirements/2026-12-25-1917-engineering-repository.md](docs/requirements/2026-12-25-1917-engineering-repository.md).
- **Formatter and linter (ENG-10):** run `npm run format` and `npm run check` before every commit. Biome sets the style, not the author. Details: [docs/requirements/2026-12-25-1956-engineering-formatter-and-linter.md](docs/requirements/2026-12-25-1956-engineering-formatter-and-linter.md).
- **Inspection after every phase (ENG-09):** a phase is finished only after its code was inspected with WebStorm and cleaned up. Follow the steps in [docs/requirements/2026-12-25-1953-engineering-code-inspection.md](docs/requirements/2026-12-25-1953-engineering-code-inspection.md).

## Decision records

Every document in `docs/` is treated as an Architecture Decision Record (ADR). Together they record what was decided and why.

- `docs/requirements/`: decisions, meaning what we build and why.
- `docs/implementations/`: implementation plans, meaning in which order we build. File name: `<YYYY-MM-DD-HHmm>-<name>.md`. If a plan and a decision differ, the decision is right.
- `docs/concepts/`: explanations of how something works, such as [the credentials](docs/concepts/2026-12-26-2114-credentials-and-usages.md). They decide nothing. If an explanation and a decision differ, the decision is right. Update the explanation when the behavior changes.

### Before you work

1. List `docs/requirements/` and read the documents for the area you will change. Read the current plan in `docs/implementations/`, and do not start work from a plan that is still Proposed.
2. Follow every **Accepted** decision.
3. Do not build on a **Proposed** decision until the user confirms it.
4. If a request conflicts with an accepted decision, name the decision ID and ask the user before you continue.

### When a decision is made

Record it in the same session. A decision that exists only in a conversation is lost.

- **File name:** `docs/requirements/<YYYY-MM-DD-HHmm>-<area>.md`, in local time. Example: `2026-12-25-1804-backend.md`.
- **Header:** date, scope, `Supersedes` and `Superseded by`.
- **Each decision:** an ID, a status, the decision, why, rejected alternatives when there were any, and consequences or risks.
- **IDs:** area prefix and number, such as `BE-01` (backend), `FE-01` (frontend), `INF-01` (infrastructure) and `ENG-01` (engineering principles). Continue the numbering across files and never reuse an ID.
- **Status:** `Proposed`, `Accepted`, `Rejected` or `Superseded by <ID>`.
- Mark a decision as Accepted only when the user agreed to it.
- An accepted engineering decision (`ENG`) is also added to "Engineering standards" in this file, in the same commit, with a link. When it changes, change the summary here too.
- Separate checked facts from assumptions, and link the source of external facts.
- Never write secrets, tokens or `.env` values in a document.

### When a decision changes

This applies when a decision changes, and also when the implementation ends up different from what a document says.

Do not rewrite or delete the old text. Record the change in a new document, then mark exactly which old statements it replaces:

- **Whole decision replaced:** change its status to `Superseded by <ID>`.
- **Only some statements replaced:** keep the status and add `, partly superseded by <ID>`. Directly below each replaced statement, add this note:

  `> **Superseded by <ID> (<YYYY-MM-DD>):** <what is true now, in one sentence>`

- **Headers:** in the old document, add the new file and the affected IDs to `Superseded by`. In the new document, list the old file and IDs in `Supersedes`.

If the implementation differs from an accepted decision and the user has not agreed to the change, ask the user first. Do not supersede a decision only to match the code.

These other edits to an existing document are allowed: status changes, closing open items, new glossary terms, typo fixes and broken links.

### Before you finish a task

This is the last step of every task that changed code, configuration or a decision:

1. Read your complete diff again and compare it with each point in "Engineering standards". Fix what does not follow them.
2. Compare the final result with every decision it touches, in all documents, not only the newest one.
3. Search `docs/` for other statements that are no longer true, including requirements, tables, risks and open items.
4. Mark each one as superseded, as described above.
5. Tell the user which statements were superseded and by which ID, or say that none were.
