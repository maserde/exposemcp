# ExposeMCP console

The web interface of the Hub ([FE-01](../../docs/requirements/2026-12-30-1148-frontend-console.md)). The Hub serves it on its start page, and every page reads and changes the Hub through its API.

Run the commands from the repository root:

| Command                               | What it does                                                     |
| ------------------------------------- | ---------------------------------------------------------------- |
| `npm run dev -w @exposemcp/console`   | Builds the console again after each change.                      |
| `npm run check -w @exposemcp/console` | Checks the types. `npm run check` includes it.                   |
| `npm run build -w @exposemcp/console` | Writes `dist/index.html`.                                        |
| `npm run api -w @exposemcp/console`   | Writes the API code again. Run it after a change of a Hub route. |

A Hub that runs from the source needs the build before it starts. It reads the file only then, so restart it after a new build.

The folders in `src/`:

- `api/`: Session, the code that reads the Hub (`load.ts`) and changes it (`changes.ts`), and API code in `generated/`. Do not edit the generated code.
- `pages/`: One file for each page.
- `patterns/`: Parts that several pages use, such as the access picker.
- `ui/`: Basic controls, most of them around Reka UI.
- `lib/`: Shared functions.
- `data/`: The data that the pages show (`store.ts`), what they read later (`source.ts`) and what they can change (`changes.ts`).

A button appears only when `can()` in `data/store.ts` allows its action. Run every change through `change()` in `lib/change.ts`: it shows problems, asks for a new login when the Hub wants one, and reads the data again.
