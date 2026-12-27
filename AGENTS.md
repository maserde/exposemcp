# AGENTS.md

Guide for AI agents working on this project. This file has the way of working, and [ENGINEERING.md](ENGINEERING.md) has the engineering standards. There are no other files with rules for agents: `CLAUDE.md` only imports this one.

## What this project is

**ExposeMCP** is a self-hosted MCP gateway to reach private MCP servers safely over the internet. In code, packages and paths the name is `exposemcp` (ENG-11). It has two parts:

- **Hub:** the public service. It owns the console (the web interface), authentication, exposure and access control.
- **Relay:** the private service that runs next to the MCPs. It owns MCP configuration and MCP secrets.

The code is in `packages/`: `hub` (runs in Docker), `relay` (a normal program on the host that starts the MCPs directly, BE-53), `shared` (used by both) and `dummy-mcp` (only for tests). Node runs the TypeScript directly, without a build step. Only the Relay is also built into one file for npm, with `npm run build -w @exposemcp/relay` (BE-54). Format a change with `npm run format`, and check it with `npm run check` and `npm test`. The newest result document in `docs/implementations/` shows what is finished.

## Engineering standards

**Read [ENGINEERING.md](ENGINEERING.md) completely before you write code.** It is the only place for the engineering standards, and they are mandatory for every change, also for a small fix, a test or a delegated task. Tools that support imports load it here:

@ENGINEERING.md

- **A new or changed standard** goes only into that file, in the way that ENG-21 describes. Do not repeat a standard here or in `docs/`.
- **If you delegate work,** tell the other agent to read this file, `ENGINEERING.md` and the documents for its task, and check the result against them yourself.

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
- **IDs:** area prefix and number, such as `BE-01` (backend), `FE-01` (frontend) and `INF-01` (infrastructure). Continue the numbering across files and never reuse an ID.
- **Status:** `Proposed`, `Accepted`, `Rejected` or `Superseded by <ID>`.
- Mark a decision as Accepted only when the user agreed to it.
- **Exception:** an engineering standard (`ENG`) gets no document here. It is recorded only in [ENGINEERING.md](ENGINEERING.md) (ENG-21).
- Separate checked facts from assumptions, and link the source of external facts.
- Never write secrets, tokens or `.env` values in a document.

### When a decision changes

This applies when a decision changes, and also when the implementation ends up different from what a document says.

For an engineering standard, follow ENG-21 in [ENGINEERING.md](ENGINEERING.md) instead. For every other decision, do not rewrite or delete the old text. Record the change in a new document, then mark exactly which old statements it replaces:

- **Whole decision replaced:** change its status to `Superseded by <ID>`.
- **Only some statements replaced:** keep the status and add `, partly superseded by <ID>`. Directly below each replaced statement, add this note:

  `> **Superseded by <ID> (<YYYY-MM-DD>):** <what is true now, in one sentence>`

- **Headers:** in the old document, add the new file and the affected IDs to `Superseded by`. In the new document, list the old file and IDs in `Supersedes`.

If the implementation differs from an accepted decision and the user has not agreed to the change, ask the user first. Do not supersede a decision only to match the code.

These other edits to an existing document are allowed: status changes, closing open items, new glossary terms, typo fixes and broken links.

### Before you finish a task

This is the last step of every task that changed code, configuration or a decision:

1. Read your complete diff again and compare it with each standard in [ENGINEERING.md](ENGINEERING.md). Fix what does not follow them.
2. Compare the final result with every decision it touches, in all documents, not only the newest one.
3. Search `docs/` for other statements that are no longer true, including requirements, tables, risks and open items.
4. Mark each one as superseded, as described above.
5. Tell the user which statements were superseded and by which ID, or say that none were.
