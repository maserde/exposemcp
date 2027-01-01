# Frontend: the console package

- **Date:** 2026-12-30 11:48 WIB
- **Scope:** The web pages of the console, their package and libraries
- **Related:** ENG-06, ENG-17, ENG-18, ENG-19, [BE-30](2026-12-25-1838-backend-rest-api.md), [BE-66](2026-12-26-1206-backend-dashboard-data.md), [BE-90](2026-12-28-1643-backend-mcp-tool-groups.md)

## Decision

### FE-01. The console is a Vue app in its own package

**Status:** Accepted

**Decision:** The pages of the console are in `packages/console`.
- **Libraries:** Vue 3, Reka UI for accessible dialogs, menus and lists, Tailwind CSS 4, Vite.
- There are two builds: a clickable prototype with sample data that calls no Hub, and the console of a Hub (FE-03). Both use the same pages. Only the source of the data differs.
- `npm run check` also checks the types of the console. It has its own TypeScript 5, because `vue-tsc` does not run on TypeScript 7 yet.
- Biome also formats and checks the templates of Vue files. Its support for this is experimental.

**Why:** the pages are the missing part of the console. One repository keeps them next to the API that they use, and one change can cover both.

**Risks:**
- **Medium:** the shapes for the pages in `src/data/types.ts` are written by hand. `src/api/load.ts` makes them from the generated types (FE-04), so a difference from the API is a type error.
- **Low:** Biome can format Vue templates differently after an update.

**Open:** custom roles (BE-86) and login providers (BE-93 to BE-99), which have no pages yet.

### FE-02. Lists that can grow have a search

**Status:** Accepted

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

### FE-03. The Hub serves the console on its own hostname

**Status:** Accepted

**Decision:** `GET /` on the hostname of the Hub returns the console, one HTML file with its scripts, styles and fonts.
- The Hub image contains the file. A Hub that runs from the source needs `npm run build -w @exposemcp/console` first. Without the file, it logs `console_not_built` and has no start page.
- The hostnames of MCPs never return it.
- The console for a Hub never contains sample data.
- A content security policy allows only the scripts in this file, by their hash, and requests only to the Hub.
- Pages use the hash of the address, for example `#mcps`, so the Hub needs only one route.

**Why:** the session cookie belongs to the hostname of the Hub, and the Hub refuses changes from another origin. One file needs no library for static files.

**Alternatives rejected:**
- **The console on another hostname:** it needs cross-origin requests and a weaker cookie.
- **Separate files with `@fastify/static`:** one more library and more public routes, for a page of about 260 KB.

**Risks:**
- **Low:** the browser loads the whole file again after each update of the Hub.
- **Low:** styles must be `'unsafe-inline'`, because Reka UI uses style attributes.

### FE-04. The API code of the console is generated

**Status:** Accepted

**Decision:** `npm run api -w @exposemcp/console` writes `src/api/generated/` from the routes of the Hub with `@hey-api/openapi-ts`. The result is in Git. A test fails when it does not match the routes.

**Why:** names and shapes cannot differ from the API (ENG-04), and the console imports nothing from the Hub (ENG-19).

**Alternatives rejected:**
- **`openapi-typescript`:** in maintenance mode, without security fixes.
- **Types written by hand:** they can differ from the API.

**Risks:**
- **Low:** the generator is a 0.x version, so an update can change the generated names. It does not run on TypeScript 7 yet, so it uses the TypeScript 5 of the console.
