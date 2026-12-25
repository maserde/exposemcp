# AGENTS.md

Guide for AI agents working on this project. This file is the single source of rules: `CLAUDE.md` only imports it.

## What this project is

**ExposeMCP** is a self-hosted MCP gateway to reach private MCP servers safely over the internet. In code, packages and paths the name is `exposemcp` (ENG-11). It has two parts:

- **Hub:** the public service. It owns the dashboard, authentication, exposure and access control.
- **Relay:** the private service that runs next to the MCPs. It owns MCP configuration and MCP secrets.

The code is in `packages/`: `hub` (runs in Docker), `relay` (a normal program on the host that starts the MCPs directly, BE-53), `shared` (used by both) and `dummy-mcp` (only for tests). Node runs the TypeScript directly, without a build step. Only the Relay is also built into one file for npm, with `npm run build -w @exposemcp/relay` (BE-54). Format a change with `npm run format`, and check it with `npm run check` and `npm test`. The newest result document in `docs/implementations/` shows what is finished.

## Engineering principles

These apply to all code. Details and reasons are in [docs/requirements/2026-12-25-1837-engineering-principles.md](docs/requirements/2026-12-25-1837-engineering-principles.md). Read it before you write code.

- **Simple and small (ENG-01):** follow KISS and DRY. Keep code readable, reusable and maintainable. Do not build for needs that do not exist yet.
- **Library first (ENG-02):** before you build something, look for existing project code, a built-in feature, an official SDK or a trusted library, in this order. Write your own only when necessary, and record why.
- **No own security code (ENG-03):** use trusted libraries for encryption, hashing, signatures, tokens, login, sessions and input validation. If none fits, ask the user.
- **REST API (BE-30):** the API for the frontend follows REST conventions. Read [docs/requirements/2026-12-25-1838-backend-rest-api.md](docs/requirements/2026-12-25-1838-backend-rest-api.md) before you add or change a route.
- **Consistent names and shapes (ENG-04):** before you decide a name, or a request or response shape, read the existing code for the same or similar resources and reuse it. Use the terms and base shapes in [docs/requirements/2026-12-25-1840-engineering-consistency.md](docs/requirements/2026-12-25-1840-engineering-consistency.md). If the existing code is inconsistent, tell the user.
- **Easy to debug (ENG-05):** a developer who did not write the code must be able to find a problem from the logs. Log the start, result and real cause of failures for every flow, with the `requestId`. Never log secrets. Read [docs/requirements/2026-12-25-1848-backend-observability.md](docs/requirements/2026-12-25-1848-backend-observability.md).
- **Formatter and linter (ENG-10):** run `npm run format` and `npm run check` before every commit. Biome sets the style, not the author. Details: [docs/requirements/2026-12-25-1956-engineering-formatter-and-linter.md](docs/requirements/2026-12-25-1956-engineering-formatter-and-linter.md).
- **Inspection after every phase (ENG-09):** a phase is finished only after its code was inspected with WebStorm and cleaned up. Follow the steps in [docs/requirements/2026-12-25-1953-engineering-code-inspection.md](docs/requirements/2026-12-25-1953-engineering-code-inspection.md).
- **Public repository (INF-06):** everything here is public. Never write secrets, real hostnames, personal data, or details about the owner's own machine and accounts into code, documents or commit messages.

## Decision records

Every document in `docs/` is treated as an Architecture Decision Record (ADR). Together they record what was decided and why.

- `docs/requirements/`: decisions, meaning what we build and why.
- `docs/implementations/`: implementation plans, meaning in which order we build. File name: `<YYYY-MM-DD-HHmm>-<name>.md`. If a plan and a decision differ, the decision is right.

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

1. Compare the final result with every decision it touches, in all documents, not only the newest one.
2. Search `docs/` for other statements that are no longer true, including requirements, tables, risks and open items.
3. Mark each one as superseded, as described above.
4. Tell the user which statements were superseded and by which ID, or say that none were.
