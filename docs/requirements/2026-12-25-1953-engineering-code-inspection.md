# Engineering: code inspection after every phase

- **Date:** 2026-12-25 19:53 WIB
- **Scope:** All code in this project
- **Supersedes:** none. Extends ENG-01 in [2026-12-25-1837-engineering-principles.md](2026-12-25-1837-engineering-principles.md) and ENG-08 in [2026-12-25-1917-engineering-repository.md](2026-12-25-1917-engineering-repository.md)
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decision

### ENG-09. Inspect the code with WebStorm at the end of every phase

**Status:** Accepted

**Decision:** A phase is finished only after its code was inspected with WebStorm and cleaned up. This happens before the next phase starts.

**Steps:**
1. Run the WebStorm inspection on every file that changed in the phase.
2. Fix the real findings. If a finding stays on purpose, write the reason in the phase result.
3. Read the changed code for problems that an inspection does not find: classes or functions with several purposes, repeated code, deep nesting, unclear names and unused options.
4. Run all tests again. The cleanup does not change behavior.

**Why:** Small problems are cheap to fix directly after a phase, and expensive when the next phase is built on them.
