# Frontend: the console package

- **Date:** 2026-12-30 11:48 WIB
- **Scope:** The web pages of the console, their package and libraries
- **Related:** ENG-06, ENG-17, ENG-18, ENG-19, [BE-30](2026-12-25-1838-backend-rest-api.md), [BE-66](2026-12-26-1206-backend-dashboard-data.md), [BE-90](2026-12-28-1643-backend-mcp-tool-groups.md)

## Decision

### FE-01. The console is a Vue app in its own package

**Status:** Proposed

**Decision:** The pages of the console are in `packages/console`.
- **Libraries:** Vue 3, Reka UI for accessible dialogs, menus and lists, Tailwind CSS 4, Vite.
- **Now:** a clickable prototype with sample data. It calls no Hub, and the Hub image does not contain it.
- `npm run check` also checks the types of the console. It has its own TypeScript 5, because `vue-tsc` does not run on TypeScript 7 yet.
- Biome also formats and checks the templates of Vue files. Its support for this is experimental.

**Why:** the pages are the missing part of the console. One repository keeps them next to the API that they use, and one change can cover both.

**Risks:**
- **Medium:** the sample shapes in `src/data/types.ts` are written by hand and can differ from the API. Replace them with types from the OpenAPI document when the pages use the API.
- **Low:** Biome can format Vue templates differently after an update.

**Open:** how the Hub serves the pages, and custom roles (BE-86) and login providers (BE-93 to BE-99), which have no pages yet.

### FE-02. Lists that can grow have a search

**Status:** Proposed

**Decision:** Every table, list of checkboxes and dropdown with MCPs, tools, people, apps, API keys, groups or Relays has a search. Short fixed lists, such as the result of a call, do not.

**Why:** these lists grow with the use of the Hub.

**Open:** the API has no text search. The pages can read all pages of a list (at most 100 rows each) and search in the browser. These additions to the API would avoid that:

| Addition | Used for |
|---|---|
| `q` for `/mcps`, `/tools`, `/users`, `/api-keys`, `/clients`, `/mcp-tool-groups`, `/relays` and `/me/mcps` | Search |
| `mcpToolGroupId` filter for `/users`, `/api-keys` and `/clients` | Members of a group. A group has only counts now |
| Change all members of a group in one request | Now one request for each user, key and app, which can stop halfway |
| List of callers in the activity | Filter by caller |
| Number of tools in the MCP | "2 of 5 tools" without one request for each MCP |
| `ids` filter for lists | Names of selected items that are not on the loaded page |
| Group links in `/me` | A listed person cannot see the address of a [group link](2026-12-30-1255-backend-mcp-group-link.md) on "My access" |
