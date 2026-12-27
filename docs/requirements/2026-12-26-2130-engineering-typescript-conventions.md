# Engineering: TypeScript conventions

- **Date:** 2026-12-26 21:30 WIB
- **Scope:** How the code uses TypeScript, starting with class members
- **Supersedes:** none
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

The audit in phase R3b of the [refactoring plan](../implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md) can add more conventions.

## Decisions

### ENG-15. Class members use the TypeScript modifiers

**Status:** Accepted

**Decision:** Private class members use the keyword `private`, not `#name`. `protected` is used only when a subclass needs the member. A member without a modifier is public, so `public` is not written.

**Why:** The owner finds the keywords cleaner to read. The code also used both forms: 36 classes had `#name` and 2 had `private`.

**Alternative rejected:** `#name` everywhere. It is also private while the program runs, but harder to read.

**Risk:** `private` is checked only by TypeScript. If an object is logged or changed to JSON, its private values are visible, for example a key. So an object of a class is never logged or sent as a whole, only named fields of it. Phase R3b checks this for every class that holds a secret.

**Consequences:**
- Parameter properties such as `constructor(private db: Database)` are not possible, because Node runs the code without a build step. Fields are declared and assigned.
- The change happens in one step in phase R3b, without a change of behavior.

### ENG-16. TypeScript rules after the audit

**Status:** Accepted

**Decision:** The audit of all 223 TypeScript files on 2026-12-26 led to these rules:

| Rule | Checked by |
|---|---|
| `private` instead of `#name`, and no written `public` (ENG-15) | Biome: `useConsistentMemberAccessibility` with `noPublic`, and a small plugin of this project that reports `#name` |
| A private field that never gets a new value is `readonly` | Biome: `useReadonlyClassProperties` |
| `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch` and `noUncheckedSideEffectImports` are on | TypeScript |
| Data from outside, such as a request, a file, a token or an answer of a vendor, is checked before it gets a type | Review |
| No `any` outside of tests. `!` is used only if the value cannot be missing. A forced cast (`as unknown as`) needs a reason, such as a type of a library | Biome for `any`, review for the rest |
| `interface` for objects, `type` for unions and types that are derived from others | Review |

**Why:** A rule that a tool checks also works when a developer or an agent forgets it. The compiler options reported nothing when they were tested, so they cost nothing today.

**Alternatives rejected:** These rules report many places that are correct, so real problems would be lost between them:
- Biome: a ban of every cast (48 places outside of tests), of every `!` (36) and of every number without a name (162).
- TypeScript: `noPropertyAccessFromIndexSignature` (55 places). `exactOptionalPropertyTypes` (24 places) found no defect either. It can be looked at again when R4 changes the types.

**Consequence:** Rules that only a review checks can still be missed. The final step in `AGENTS.md` compares each change with them.
