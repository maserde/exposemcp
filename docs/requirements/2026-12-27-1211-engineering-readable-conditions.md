# Engineering: readable conditions

- **Date:** 2026-12-27 12:11 WIB
- **Scope:** Conditions in all code of this project, such as `if`, `? :` and `return`
- **Supersedes:** none. Extends ENG-01 in [2026-12-25-1837-engineering-principles.md](2026-12-25-1837-engineering-principles.md) and ENG-12 in [2026-12-26-1909-engineering-code-quality.md](2026-12-26-1909-engineering-code-quality.md)
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decision

### ENG-20. Complex conditions are split into named variables

**Status:** Accepted

**Decision:** A complex condition is split into variables whose names say what each part means. The condition then compares only these names, so it can be read as a sentence.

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

**Rules:**
- A condition is complex when it mixes `&&` and `||` with comparisons or calls that have no name, or when it has so many parts that a reader must stop to understand it.
- The name says the meaning, not the comparison: `canManageCommands`, not `levelIsAll`. It starts with a word such as `is`, `has`, `can`, `needs`, `touches` or `writes`.
- Prefer a positive name. `!canManageCommands` is easier to read than `!cannotManageCommands`.
- A part that is needed in more than one place is a function with a name.
- A short list of simple checks with only `&&` or only `||` can stay as it is, such as the comparison of four fields.
- A variable is always calculated, but the right side of `&&` and `||` is not. If a part has an effect, is slow, or can fail when an earlier part is false, keep the order with an earlier `return` or a function.

**Why:** The owner asked for it. Many of these conditions decide about security, such as what the Hub may change on a Relay. A mistake in them must be easy to see in a review.

**Alternatives rejected:**
- A comment above the condition: it can become wrong when the condition changes, and the reader must still understand the condition.
- A limit in Biome only: its rule for complexity counts a whole function. It does not find a single condition that is hard to read.

**Consequences and risks:**
- **Low:** there is no automatic check. Reviews and the last step of each task must look for it.
- Older code changes only when its lines are changed for another reason (ENG-13).
