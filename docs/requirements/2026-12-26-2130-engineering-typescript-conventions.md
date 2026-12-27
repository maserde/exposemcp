# Engineering: TypeScript conventions

- **Date:** 2026-12-26 21:30 WIB
- **Scope:** How the code uses TypeScript
- **Related:** phase R3b of the [refactoring plan](../implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md)

## Decisions

### ENG-15. Class members use the TypeScript modifiers

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** the owner finds the keywords cleaner to read. The code also used both forms before.

**Alternative rejected:** `#name` everywhere. It is also private while the program runs, but harder to read.

**Risk:** `private` is checked only by TypeScript. If an object is logged or changed to JSON, its private values are visible, for example a key.

### ENG-16. TypeScript rules after the audit

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md).

**Why:** a rule that a tool checks also works when a developer or an agent forgets it. The compiler options reported nothing when they were tested, so they cost nothing.

**How Biome checks them:** `useConsistentMemberAccessibility` with `noPublic`, `useReadonlyClassProperties`, and a small plugin of this project that reports `#name`.

**Alternatives rejected:** these rules report many correct places, so real problems would be lost between them:
- Biome: a ban of every cast (48 places outside of tests), of every `!` (36) and of every number without a name (162).
- TypeScript: `noPropertyAccessFromIndexSignature` (55 places) and `exactOptionalPropertyTypes` (24 places, no defect found).

**Risk:** rules that only a review checks can still be missed. The final step in `AGENTS.md` compares each change with them.
