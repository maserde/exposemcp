# ExposeMCP console

The web interface of the Hub ([FE-01](../../docs/requirements/2026-12-30-1148-frontend-console.md)). It is a clickable prototype: all data is sample data in `src/data/store.ts`, and nothing calls a Hub. Reloading the page resets every change.

Run the commands from the repository root:

| Command                                 | What it does                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------- |
| `npm run dev -w @exposemcp/console`     | Starts the console and reloads it after a change.                                       |
| `npm run check -w @exposemcp/console`   | Checks the types. `npm run check` includes it.                                          |
| `npm run build -w @exposemcp/console`   | Writes one file, `packages/console/dist/index.html`, which also opens without a server. |
| `npm run preview -w @exposemcp/console` | Serves the built file at `http://localhost:4180`.                                       |

The folders in `src/`:

- `pages/`: One file for each page.
- `patterns/`: Parts that several pages use, such as the access picker.
- `ui/`: Basic controls, most of them around Reka UI.
- `lib/`: Shared functions.
- `data/`: Sample data, with shapes that follow the REST API.
