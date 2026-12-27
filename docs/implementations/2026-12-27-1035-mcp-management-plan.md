# Implementation plan: manage the MCPs of a Relay from the Hub

- **Date:** 2026-12-27 10:35 WIB
- **Status:** Accepted (2026-12-27)
- **Scope:** Relay, Hub API and `hub` CLI. The pages of the console are not included
- **Based on:** BE-79 to BE-85 in [2026-12-27-1035-backend-mcp-management.md](../requirements/2026-12-27-1035-backend-mcp-management.md)

This plan says in which order we build. The decision says what we build. If they differ, the decision is right.

## Rules for every phase

- Every commit builds and passes its tests (ENG-08).
- Every new route is tested through the local socket and through a console session: owner, listed user, old login and no login (BE-81).
- An old Relay with a new Hub, and a new Relay with an old Hub, keep working.
- Tests check that no secret, address or command is in the logs, the audit log or the database of the Hub.
- A phase ends with `npm run check`, `npm test` with `TEST_POSTGRES_URL`, a check of the OpenAPI document and the WebStorm inspection (ENG-09).
- Phases M1 to M4 are released together, so no version offers a management level without its protections.

## Phases

### M1: level and support

**Finished on 2026-12-27.** ClickUp Brain wrote the code and tests. Claude checked the changes, and tested the part of the Hub also without the part of the Relay. All tests pass on SQLite. The PostgreSQL test was skipped, and M1 does not change the database.

WebStorm inspection: only older findings in lines that did not change. The two missing `await` in `relay.ts` are correct, because `Promise.allSettled` waits for them.

For M2: the Relay must read the level again from the pairing file directly before each change. The level in memory can be about two seconds old, so a change could otherwise still pass after the owner chose `off`.

| # | Work | Package |
|---|---|---|
| 1.1 | The level in the pairing file, with `off` for existing files | `relay` |
| 1.2 | `relay management`, with the risks of each level. New risk text in `relay pair`, because "The Hub can never add an MCP" is then only true for `off` | `relay` |
| 1.3 | The optional level in the MCP list message | `shared` |
| 1.4 | `managementLevel` in the Relay response and in `hub relays list` | `hub` |

**Done when:** the owner sees the level of each Relay. A new pairing resets it, and a key change keeps it.

### M2: URL MCPs without secrets

**Finished on 2026-12-27.** ClickUp Brain wrote the code and tests. Claude reviewed them, sent five corrections, and tested the part of the Relay also without the part of the Hub. All tests pass on SQLite and PostgreSQL.

Details that the decision did not name:

- The Relay refuses a reference such as `${NAME}` in an entry from the Hub. Otherwise a compromised Hub could send a value from `.env` to its own address. M3 allows references, but only to secrets of the same MCP.
- `revision` is made with a random key that is new at each start of the Relay. A plain hash would let the Hub guess short secrets in `mcp.json`. After a restart of the Relay, the entry must be read again.
- `hub-mcps.json` exists since M2, without secrets. It shows which entries came from the Hub.
- The new error `relay_change_failed` (502) means that the Relay refused or could not write the change, and nothing was changed.
- In `mcp.json`, names that are whole numbers, such as `9`, can move to another position. All other names keep their order.

WebStorm inspection: only weak warnings and one style warning in the new code, without an effect on behavior.

| # | Work | Package |
|---|---|---|
| 2.1 | Messages for reading, adding, changing and removing an entry, with their results | `shared` |
| 2.2 | Signature of a change, with the existing proof functions | `shared` |
| 2.3 | Check and write `mcp.json` in the load queue, with `revision` | `relay` |
| 2.4 | Open requests on the connection: time limit, lost connection, disconnect | `hub`, `modules/relays` |
| 2.5 | The rules for an entry move from the Relay to `shared`, for both packages (BE-85) | `shared`, `relay` |
| 2.6 | The routes of BE-84, their errors and the audit entries | `hub`, `modules/mcps` |
| 2.7 | The commands `add`, `edit`, `config` and `uninstall`, and the clearer messages of `remove` | `hub`, `cli` |

**Done when:** an MCP with Streamable HTTP and one with SSE can be added, used, changed and removed without access to the machine, and an entry can change between both. A changed or repeated message is refused. A local edit at the same moment is never lost without an error.

### M3: encrypted secrets

**Finished on 2026-12-27.** ClickUp Brain wrote the code and tests. Claude reviewed them, sent five corrections, and tested the part of the Relay also without the part of the Hub. All tests pass on SQLite and PostgreSQL.

Details that the decision did not name:

- **A crash during a change:** two files change, `hub-mcps.json` and `mcp.json`. For an edit, `hub-mcps.json` keeps the old and the new version until `mcp.json` is replaced. So the Relay always knows that an entry came from the Hub, and never gives it a value from `.env`. The next load finishes the cleanup.
- **A damaged `hub-mcps.json`:** entries with references do not start, because nobody can know who wrote them. Entries without references start, and MCPs that already run are not stopped.
- **A local edit of an entry from the Hub:** with the same address, it can use its secrets from the Hub and the values from `.env`. With another address, it can use only the values from `.env`.
- **References** are allowed in headers, and in an address only after the host and port. The headers `Authorization`, `Proxy-Authorization`, `Cookie` and `X-API-Key` are refused without a reference. For other headers, the Relay cannot know if a plain value is a secret.
- **The new address rule** is the same at `url` and `all`: with a new address, every secret must be entered again.
- **A missing secret** is a `validation_failed` (422) that names the missing secrets.
- **Logs:** the Relay does not log text from an MCP that uses secrets from the Hub, because the MCP could repeat a secret in another form.

Not tested by hand: the hidden input of a secret in a real terminal. The automatic tests use a pipe. It is part of the real test in M5.

WebStorm inspection: only weak warnings and two style warnings, without an effect on behavior.

| # | Work | Package |
|---|---|---|
| 3.1 | Key pair of the Relay in memory, and its signed public key in the MCP list message | `relay`, `shared` |
| 3.2 | Encryption in the CLI process, before the API is called | `hub`, `cli` |
| 3.3 | `hub-mcps.json`, and references that only work for their own MCP and address | `relay` |
| 3.4 | Hide secret values when an entry is read, and in the logs of the Relay | `relay` |
| 3.5 | The new file in the backup and restore of the Relay | `relay`, `shared` |

**Done when:** an MCP with a token works, with Streamable HTTP and with SSE. The tests show that the token cannot be used for another MCP or address, and that the Hub cannot use a value from `.env`. One test encrypts only with Web Crypto functions, as a browser would.

### M4: command MCPs

**Finished on 2026-12-27.** ClickUp Brain wrote the code and tests. Claude reviewed them, sent four corrections, and split the complex conditions of all phases into named variables (ENG-20). All tests pass on SQLite and PostgreSQL. The parts of the Relay and the Hub are one commit, because both need the same message format.

Details that the decision did not name:

- **References** are allowed in `args` and in the values of `env`, but not in `command`. A secret for a command cannot be used for an address, or the other way around.
- **A changed command keeps its secrets.** Only a change between a command and an address needs every secret again. This adds no new risk, because at `all` a compromised Hub can read them anyway (BE-79).
- **Plain values** in `args` and `env` are accepted, and the Hub can see them. The Hub cannot know if such a value is a secret.
- **A damaged entry** in `mcp.json` can be seen as hidden and uninstalled at the level `all`.
- **Lowering the level** from `all` to `url` does not stop command MCPs that already run.
- **Logs:** the output of a command stays in the log of the Relay with the secret values replaced, also for secrets from the Hub. Without it, nobody could find out why a command does not start. A secret that the program prints in another form, such as Base64, is not replaced. The stricter rule of M3 is only for addresses.

WebStorm inspection: only weak warnings and three style warnings, without an effect on behavior.

| # | Work | Package |
|---|---|---|
| 4.1 | Allow `command` entries at the level `all` | `relay`, `hub` |
| 4.2 | Hide an exposed MCP before its command changes, as for an address in M2 | `hub` |

**Done when:** a stdio MCP with arguments and a secret in `env` can be added, used, changed and removed. An entry can change between stdio and an address. The level `url` refuses every change that concerns a command, also when the Hub sends it without its own checks.

### M5: security review and documentation

**Finished on 2026-12-27.** The review, the tests and what is open are in the [result](2026-12-27-1320-mcp-management-result.md).

| # | Work |
|---|---|
| 5.1 | A security review of all phases, by someone who did not write the code. Its main question: what can a compromised Hub do at each level? |
| 5.2 | A test of Streamable HTTP, SSE and stdio with a real Hub, Cloudflare Tunnel and Relay, with an old and a new version on each side |
| 5.3 | README, Relay README and the [credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md) |
| 5.4 | A result document |

## Risks

| Impact | Risk | Protection |
|---|---|---|
| **High** | A mistake in the check of the level lets the Hub run commands | The Relay checks the level itself. Tests send forbidden changes directly to the Relay |
| **High** | A failed write damages `mcp.json`, and all MCPs of the Relay are gone | Replace the file in one step, only after the whole new content was checked |
| **Medium** | A local edit and a change from the Hub overlap | Read the file again directly before writing. A very small gap remains, because an editor does not lock the file |
| **Medium** | The owner loses the formatting of `mcp.json` | A change writes the file again as normal JSON. Fields that the Relay does not know stay. The documentation says so |
