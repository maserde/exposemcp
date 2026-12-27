# Infrastructure: documentation for users

- **Date:** 2026-12-27 20:23 WIB
- **Scope:** Where the documentation for users of ExposeMCP lives
- **Related:** [INF-06](2026-12-26-0430-infrastructure-public-project.md). The manual is public like everything in the repository

## Decision

### INF-10. The user manual is plain Markdown in `manual/`

**Status:** Accepted

**Decision:**
- The documentation for people who use ExposeMCP is in [`manual/`](../../manual/README.md): prerequisites, quickstart, how it works, glossary, configuration, concepts, guides, technical reference and contributing.
- The root [README.md](../../README.md) links to it.
- It is plain Markdown that GitHub shows. No documentation service or site generator.
- `docs/` stays for decisions, plans, results and explanations of the development.

**Why:** users need documentation written for them, and this costs nothing and lives next to the code.

**Alternatives rejected:**
- **Mintlify:** too expensive.
- **A site generator such as VitePress:** a new dependency and build step. It can be added later on the same files.

**Risks:**
- **Medium:** the manual can become outdated. `npm run check` does not check its links.
- **Low:** the README repeats parts of the manual.
