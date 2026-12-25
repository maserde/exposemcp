# Backend: database library

- **Date:** 2026-12-25 18:40 WIB
- **Scope:** Database library of the Hub, MVP
- **Supersedes:** part of BE-14 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** none

## Decisions

### BE-31. The Hub uses Kysely

**Status:** Accepted

**Decision:** The Hub uses Kysely for queries and migrations. The other rules in BE-14 still apply: queries only in repositories, simple column types, and tests on SQLite and PostgreSQL.

**Why:** It is small, typed, and has official drivers for SQLite, PostgreSQL and MySQL. Most queries stay the same when the driver changes. The Hub needs only about 10 to 15 simple tables.

**Alternatives rejected:**
- MikroORM: supports several databases, but a full ORM is larger than needed.
- Drizzle: tables are defined per database type.
- Prisma: one database type per schema.

The versions and Kysely drivers were checked on 2026-12-25. The migration details of the other libraries come from general knowledge.

**Consequences:**
- Table types and migrations are written by hand.
- The version is below 1.0 (0.29.10), so updates can contain breaking changes. Pin it.

## References

- [Kysely dialects](https://kysely.dev/docs/dialects)
