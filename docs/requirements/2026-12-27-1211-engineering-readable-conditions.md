# Engineering: readable conditions

- **Date:** 2026-12-27 12:11 WIB
- **Scope:** Conditions in all code of this project, such as `if`, `? :` and `return`
- **Related:** ENG-01, ENG-12

## Decision

### ENG-20. Complex conditions are split into named variables

**Status:** Accepted. The current rules are in [ENGINEERING.md](../../ENGINEERING.md), and the [background](../concepts/2026-12-27-1954-engineering-standards-background.md) has an example.

**Why:** the owner asked for it. Many of these conditions decide about security, such as what the Hub may change on a Relay. A mistake in them must be easy to see in a review.

**Alternatives rejected:**
- A comment above the condition: it can become wrong when the condition changes, and the reader must still understand the condition.
- A limit in Biome only: its rule for complexity counts a whole function. It does not find a single condition that is hard to read.

**Risk (Low):** there is no automatic check. Reviews and the last step of each task must look for it. Older code changes only when its lines are changed for another reason (ENG-13).
