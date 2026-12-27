# Backend: database library

- **Date:** 2026-12-25 18:40 WIB
- **Scope:** Database library of the Hub, MVP
- **Related:** BE-14

## Decisions

### BE-31. The Hub uses Kysely

**Status:** Accepted

**Decision:** The Hub uses Kysely for queries and migrations, with the rules of BE-14.

**Why:** It is small, typed, and has [official drivers](https://kysely.dev/docs/dialects) for SQLite, PostgreSQL and MySQL. Most queries stay the same when the driver changes. The Hub needs only simple tables.

**Alternatives rejected** (their migration details come from general knowledge, not from a check):
- MikroORM: supports several databases, but a full ORM is larger than needed.
- Drizzle: tables are defined per database type.
- Prisma: one database type per schema.

**Consequences:**
- Table types and migrations are written by hand.
- The version is below 1.0 (0.29.10 on 2026-12-25), so updates can contain breaking changes. Pin it.
