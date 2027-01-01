# AGENTS.md

Way of working for AI agents. Engineering standards: [ENGINEERING.md](ENGINEERING.md). No other agent rule files; `CLAUDE.md` only imports this one.

## What this project is

**ExposeMCP**: self-hosted MCP gateway to reach private MCP servers safely over the internet. In code, packages, paths: `exposemcp` (ENG-11).

- **Hub:** public service; owns console (web UI), authentication, exposure, access control.
- **Relay:** private service next to the MCPs; owns MCP configuration and secrets.

`packages/`: `hub` (Docker), `relay` (normal program on host, starts MCPs directly, BE-53), `shared` (both), `console` (web UI, built with Vite: one build for the Hub, one prototype with sample data, FE-03), `dummy-mcp` (tests only). Node runs TypeScript directly, no build, except `console`; Relay also built into one npm file: `npm run build -w @exposemcp/relay` (BE-54). `npm run format`; check with `npm run check` and `npm test`. Newest result document in `docs/implementations/` shows what is finished.

## Engineering standards

**Read [ENGINEERING.md](ENGINEERING.md) completely before you write code.** Not loaded automatically: open it. Only place for standards; mandatory for every change, also small fix, test, delegated task.

- New/changed standard: only there, per ENG-21. Never repeat a standard here or in `docs/`.
- Delegating: tell the other agent to read this file, `ENGINEERING.md` and its task's documents; check result against them yourself.

## Decision records

Everything in `docs/` is an ADR (what was decided and why). Documents hold **only what is true now**; git keeps old text.

- `docs/requirements/`: decisions (what, why).
- `docs/implementations/`: plans and results, `<YYYY-MM-DD-HHmm>-<name>.md`.
- `docs/concepts/`: explanations, e.g. [credentials](docs/concepts/2026-12-26-2114-credentials-and-usages.md). Decide nothing. Update when behavior changes.

Plan or explanation differs from decision → decision is right.

### How to write them

People and agents read them.

- Plain short sentences, conclusion first, bullets; tables only to compare. No narrative, no repeated text; one fact in one place, link by ID.
- Decision keeps: rule with numbers, names, limits, exceptions; why (1–2 sentences); rejected alternatives (one line each); risks, open items, external sources.
- Plan/result, outcome first: status, what was built, differences from plan, not verified, open items. Unfinished plan keeps remaining steps.
- Concept: current behavior only.
- `npm run check` fails on broken links, duplicate decision IDs and superseded notes. It cannot find contradictions: search `docs/` yourself.

### Before you work

1. List `docs/requirements/`, read documents for your area. Read current plan in `docs/implementations/`; never start from a Proposed plan.
2. Follow every **Accepted** decision.
3. Do not build on **Proposed** decision until user confirms.
4. Request conflicts with accepted decision → name its ID, ask user first.

### When a decision is made

Record in same session, else it is lost. Exception: `ENG` standards get no document, only [ENGINEERING.md](ENGINEERING.md) (ENG-21).

- File: `docs/requirements/<YYYY-MM-DD-HHmm>-<area>.md`, local time, e.g. `2026-12-25-1804-backend.md`.
- Header: date, scope, `Related` IDs if any.
- Each decision: ID, status, decision, why, rejected alternatives if any, consequences/risks.
- IDs: area prefix + number (`BE-01` backend, `FE-01` frontend, `INF-01` infrastructure); continue across files, never reuse.
- Status: `Proposed`, `Accepted`, `Rejected`, `Superseded by <ID>`. Accepted only if user agreed.
- Separate checked facts from assumptions; link source of external facts.
- Never write secrets, tokens, `.env` values.

### When a decision changes

Also when implementation ends up different from a document. Engineering standards: follow ENG-21 instead.

Implementation differs from accepted decision without user agreement → ask first. Never change a decision just to match code.

Edit the document that owns the statement, in place: write what is true now, delete the old text. No "superseded" notes.

- New decision replaces a whole one: keep the old heading (IDs stay, never reused) with one line `Superseded by <ID>.`
- New decisions still get their own ID and document.
- The commit message names every changed ID, so `git log --grep BE-34` finds the change.

### Before you finish a task

Last step of every task that changed code, configuration or a decision:

1. Reread full diff against every standard in [ENGINEERING.md](ENGINEERING.md); fix.
2. Compare result with every decision it touches, in all documents, not only newest.
3. Search `docs/` for statements no longer true: requirements, tables, risks, open items.
4. Correct each one, as above.
5. Tell user which decisions changed, by ID, or that none did.
