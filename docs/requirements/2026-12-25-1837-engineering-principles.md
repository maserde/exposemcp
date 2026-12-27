# Engineering principles

- **Date:** 2026-12-25 18:37 WIB
- **Scope:** All code in this project
- **Related:** BE-26, ENG-21

The current rules are in [ENGINEERING.md](../../ENGINEERING.md#principles).

## Decisions

### ENG-01. Keep code simple, small and readable

**Status:** Accepted

**Why:** Code stays readable, reusable, maintainable and able to grow.

### ENG-02. Look for an existing library or SDK first

**Status:** Accepted

**Why:** We build something ourselves only when it is necessary.

### ENG-03. Never write our own security code

**Status:** Accepted

**Why:** Small mistakes in security code are easy to make and hard to notice.

**Effect:** The signed random values of BE-26 use JWT with EdDSA through `jose`, not our own message format.
