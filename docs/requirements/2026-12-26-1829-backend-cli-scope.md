# Backend: what the CLI is for

- **Date:** 2026-12-26 18:29 WIB
- **Scope:** Which features get a `hub` command, and when the title and description of an MCP are built
- **Related:** BE-66

## Decision

### BE-69. The CLI is for administration and inspection

**Status:** Accepted

**Decision:** A feature gets a `hub` command when it helps the owner to manage the Hub or to find out what happens in it. Data that only makes the console easier to read gets no command.

- **Last used:** in `hub clients list` and `hub keys list`.
- **Activity:** `hub activity list`.
- **Title and description of an MCP:** no command. They are built with the pages of the console.

**Why:** in the CLI, the owner already works with the technical name of an MCP. Nobody sees a title before the console has pages, and it can be added later without losing data.

**Alternative rejected:** a command for every new field. It makes the CLI larger without helping the owner.
