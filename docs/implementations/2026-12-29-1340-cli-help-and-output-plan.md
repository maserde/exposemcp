# Implementation plan: help and output of both CLIs

- **Date:** 2026-12-29 13:40 WIB
- **Status:** Accepted (2026-12-29)
- **Scope:** The `hub` and `relay` commands. The API and the `--json` output do not change
- **Related:** BE-91 and BE-92 in [the decisions](../requirements/2026-12-29-1340-backend-cli-help-and-output.md)

## Checked with Commander 15.1.0

A small trial outside the repository showed:

- Help per level, suggestions, the alias `access-groups`, and `--json` before or after the command work.
- Unknown options, extra arguments and missing arguments are refused with exit code 1.
- `integrations set workos` and `integrations set cloudflare` can be separate commands with their own options.
- A repeated option is **not** refused by default. A small parser function per option does it.
- `--mcp --future-tools` takes `--future-tools` as the name of the MCP. `parseArgs` refuses this today, so we need our own check.

Not checked yet: the old option `--access-group`, and the terminal width inside `docker compose exec`.

## Technical choices

- **Shared part:** `packages/shared/src/cli/` gets the setup of Commander that both CLIs need: `--json`, exit codes, and the parsers for single and repeated options.
- **Commands:** each command keeps its `run` function. Its `usage` text and `input` list are replaced by arguments and options with descriptions, so one definition gives the help and the check.
- **Values that start with a dash:** refused for every option except `--arg`. `--arg -y` and `--arg=-y` both work.
- **Lists:** `table()` stays in the Hub, because the Relay has no lists. A command returns its headers and rows, and one function chooses the format of BE-92. If the terminal width is unknown, it uses 80 columns.
- **`relay logs`:** prints the same readable lines as `hub logs`. Today it prints JSON lines also without `--json`. The formatter moves to `packages/shared`.

## Phases

Every commit builds and passes (ENG-08).

### C1: Commander in the Hub

- Add Commander and the shared part. Test the three special rules first: repeated options, old names, and options per integration.
- Move all 59 commands and write the description of each option.
- **Done when:** tests cover the help of each level, a suggestion, every rule of BE-72, dash values and both old names. No refused command contacts the Hub.

### C2: lists in the Hub

- Add headers to every list, and the formats of BE-92.
- **Done when:** the existing tests with tabs pass without a change, and new tests cover a wide terminal, a narrow terminal, an empty list and control characters.

### C3: Commander in the Relay

- Move all Relay commands. The help keeps the paths of `mcp.json` and `.env`, and the note about pairing again.
- Use the shared formatter in `relay logs`.
- **Done when:** the Relay tests pass, unused options are refused, and the built npm file runs and contains the licence of Commander.

### C4: documentation and inspection

- Update `README.md`, `manual/reference/hub-cli.md` and `manual/reference/relay-cli.md`.
- Try both CLIs in a real terminal, the Hub also through `docker compose exec`.
- WebStorm inspection of all changed files (ENG-09), and the result document.

## Risks

| Impact | Risk | Protection |
|---|---|---|
| **Medium** | A command loses an option or a check during the move | The existing CLI tests, and a test that compares all command names with a literal list |
| **Low** | A script reads the text of an error message or of `relay logs` | Named in the release notes. `--json` does not change |
| **Low** | Names with wide characters, such as Chinese, are not aligned exactly | Accepted. No value is lost |
