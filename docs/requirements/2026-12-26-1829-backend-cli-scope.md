# Backend: what the CLI is for

- **Date:** 2026-12-26 18:29 WIB
- **Scope:** Which features get a `hub` command, and when the title and description of an MCP are built
- **Supersedes:** part of BE-66 in [2026-12-26-1206-backend-dashboard-data.md](2026-12-26-1206-backend-dashboard-data.md)
- **Superseded by:** none

## Decision

### BE-69. The CLI is for administration and inspection

**Status:** Accepted

**Decision:** A feature gets a `hub` command when it helps the owner to manage the Hub or to find out what happens in it. Data that only makes the dashboard easier to read gets no command.

| Data | Command | Built |
|---|---|---|
| Last used, for clients and API keys | `hub clients list`, `hub keys list` | Phase 8 |
| Activity | `hub activity list` | Phase 8 |
| Title and description of an MCP | None | With the pages of the dashboard |

**Why:**
- In the CLI, the owner already works with the technical name of an MCP. Nobody sees a title before the dashboard has pages.
- The title can be added later without losing data. The activity cannot, because the Hub cannot show calls from before it saved them.

**Alternative rejected:** a command for every new field. It makes the CLI larger without helping the owner.
