# Engineering: TypeScript conventions

- **Date:** 2026-12-26 21:30 WIB
- **Scope:** How the code uses TypeScript, starting with class members
- **Supersedes:** none
- **Superseded by:** none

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
