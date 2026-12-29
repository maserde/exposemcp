# Backend: help and output of both CLIs

- **Date:** 2026-12-29 13:40 WIB
- **Scope:** Help, input errors and text output of the `hub` and `relay` commands
- **Related:** BE-16, BE-54, BE-69, [BE-72](2026-12-26-2037-backend-audit-and-cli-input.md), [BE-90](2026-12-28-1643-backend-mcp-tool-groups.md), ENG-02

## Decisions

### BE-91. Both CLIs use Commander, and each command has its own help

**Status:** Accepted

**Decision:** The Hub CLI and the Relay CLI use the library Commander for commands, options, help and input errors. They behave the same way.

| Input | Result |
|---|---|
| `hub --help` | The command groups, one line each |
| `hub clients --help` | Only the commands of `clients` |
| `hub clients approve --help` | The arguments and options of this command, each with a description |
| `hub clients approv` | An error that suggests `approve`, exit code 1 |

**Rules:**
- The strict input of BE-72 applies to both CLIs.
- The old names of BE-90 still work.
- The names of commands and options, and the `--json` output, do not change.

**Why:** every `--help` of the Hub printed all 59 commands, and a typing mistake printed the same text without a reason. Commander has the missing parts, no dependencies and the MIT licence.

**Alternatives rejected:**
- `parseArgs` of Node.js: help per level, line wrapping and suggestions would be our own code.
- yargs: similar features, but it brings 6 direct dependencies.
- Only the Hub: the two CLIs would behave differently.

**Consequences:**
- The text of some error messages changes.
- Commander becomes part of the published npm file of the Relay (BE-54).

### BE-92. Lists are readable in a terminal and stay tab-separated in pipes

**Status:** Accepted

**Decision:** The output of a list depends on where it goes.

| Output goes to | Format |
|---|---|
| Terminal, the table fits | Aligned columns with headers |
| Terminal, the table is too wide | One block per item, with a name before each value |
| Pipe or file | Tab-separated rows without headers |
| Any, with `--json` | JSON |

**Rules:**
- No value is hidden or cut. The owner needs the full address and ID to approve a client safely (BE-09).
- Text from outside is cleaned of control characters in every text format.

**Why:** tabs do not align when names have different lengths, and columns without headers are hard to understand. Scripts that read the tab-separated output continue to work.

**Alternatives rejected:**
- Aligned columns everywhere: scripts that split at tabs would break.
- Fewer columns or cut values: they can hide what the owner must check.
- The library cli-table3: its last update was in May 2024, and simple alignment needs only a few lines (ENG-02).

**Risk:**
- **Low:** the same command can look different in a narrow and a wide terminal.

## References

- [Commander](https://github.com/tj/commander.js), version 15.1.0 checked on 2026-12-29
