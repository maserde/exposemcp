# Engineering: project structure

- **Date:** 2026-12-27 09:00 WIB
- **Scope:** Folders in all packages, mainly in the Hub, and which folder may import which
- **Related:** ENG-06, ENG-14, BE-14, BE-29. Built, see the [plan](../implementations/2026-12-27-0900-project-structure-plan.md) and the [result](../implementations/2026-12-27-0945-project-structure-result.md)

## Decision

### ENG-18. The Hub is organized in feature modules

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md), and the exact import rules are in [`biome-import-rules.json`](../../biome-import-rules.json).

**Why:** the owner wants a programmer who knows TypeScript to recognize the structure and find the right file quickly. Folders for each feature with layers inside (a modular monolith) are a common structure for Node.js services. An audit found 18 pairs of folders that imported each other, one folder with 32 files for several topics, and queries outside of repositories.

**Alternatives rejected:**
- Global folders `routes/`, `services/` and `repositories/`: familiar, but one feature is spread over many folders.
- NestJS: very familiar, but it replaces the framework (BE-29) and the simple start code.
- Clean or Hexagonal Architecture: more layers than this project needs (ENG-01).
- Only move the registration of routes: cheaper, but the old `access/` folder stays hard to understand.
- `apps/` for programs and `packages/` for libraries: common, but the owner prefers one folder. The console also gets its own package in `packages/`.

**Risks:**
- **Medium:** many files moved, so open branches get conflicts, and `git blame` needs `--follow` or `-C`.
- **Medium:** users, credentials and MCP tool groups change together in one database transaction. A split must not divide it.
- **Low:** new folders alone do not stop new cycles. `npm run check` does.

## Modules

| Module | Content |
|---|---|
| `access-grants` | Which MCPs and tools somebody can use |
| `users` | Listed users and their invitations |
| `mcp-tool-groups` | MCP tool groups |
| `credentials` | API keys and clients |
| `login` | Login and session of the console |
| `external-resources` | Public addresses and what the Hub creates for them |
| `relays` | Relays and their connections |
| `mcps` | MCPs and their tools |
| `auto-approval` | Auto-approval of new clients |
| `me` | The own data of the person who is logged in |
| `activity` | List of tool calls |
| `integration-settings` | Settings of the integrations |
| `mcp-endpoint` | The MCP endpoint, with the check of access and the OAuth metadata |

## Sources

Read as search summaries, not as complete pages:

- [Node.js Best Practices](https://github.com/goldbergyoni/nodebestpractices): structure by business components, with layers inside
- [Turborepo: structuring a repository](https://turborepo.dev/docs/crafting-your-repository/structuring-a-repository): `apps/` and `packages/`
- [Biome: noRestrictedImports](https://biomejs.dev/linter/rules/no-restricted-imports/) and [noImportCycles](https://biomejs.dev/linter/rules/no-import-cycles/)
