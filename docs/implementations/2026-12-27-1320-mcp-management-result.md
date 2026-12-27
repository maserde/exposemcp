# Result: manage the MCPs of a Relay from the Hub (phases M1 to M5)

- **Date:** 2026-12-27 13:20 WIB
- **Status:** Finished. Released with version 0.5.0
- **Based on:** [2026-12-27-1035-mcp-management-plan.md](2026-12-27-1035-mcp-management-plan.md) and BE-79 to BE-85

## Result

The owner can add, read, change and uninstall the MCPs of a Relay with the `hub` CLI or the API, for Streamable HTTP, SSE and stdio. It is off until somebody allows it on the machine of the Relay. The database did not change.

**What a compromised Hub can do:**

| Level | It can | It cannot |
|---|---|---|
| `off` | Call the exposed MCPs, as before | Change an MCP |
| `url` | Also let the Relay connect to addresses in its network, and use and delete MCPs with an address | Run a program, change the level, read `.env`, or use a value from `.env` in its own MCP |
| `all` | Everything that the OS user of the Relay can do | Nothing is protected from it. Encryption of secrets does not help here |

At every level, it can give out a false public key and read secrets that are entered after that (BE-80).

## Security review

Claude Fable 5.2 reviewed the code through ClickUp Brain by reading it. Claude Opus checked each finding against the code, and also searched for problems itself. ClickUp Brain wrote most of the code in M1 to M4, but in other conversations.

| # | Finding | Severity | Result |
|---|---|---|---|
| 1 | One very large change from a compromised Hub stopped the Relay with all its MCPs | High | Fixed. Names have a maximum length, and an answer that cannot be sent only closes the connection |
| 2 | Without `hub-mcps.json`, or after an entry was away from `mcp.json` for a moment, an MCP from the Hub got values from `.env` | High | Fixed. See below |
| 3 | `relay management off` could be lost if the Hub key changed in the same moment | Medium | Fixed with a lock. Before, 23 of 300 forced collisions lost it. Now 0 of 300 |
| 4 | A change without an answer in 15 seconds could still run later, after the owner exposed the MCP again | Low | Fixed. The Hub closes the connection, and the Relay does not start a change of a closed connection |
| 5 | After a power loss, a private file or `mcp.json` could be empty | Low | Fixed. The files are written to the disk before they replace the old ones. Not tested with a real power loss |
| 6 | An old backup could bring back a higher level without a question | Low | Fixed. A restore never raises the level, and names the level that it skipped |
| 7 | The Relay had no limit for waiting changes | Low | Fixed. At most 20 wait, as in the Hub |
| 8 | A change does not keep another owner, group or access list of `mcp.json` | Low | Not changed. The Relay and `mcp.json` belong to the same OS user |

Findings 1 to 4, 6 and 7 have a test that fails with the old code.

Details that the decisions did not name:

- **`relay.json` remembers that `hub-mcps.json` must exist** (`hubMcpsSaved`). If the file is missing, MCPs with references do not start, and the Hub cannot change MCPs. The log says how to repair it. This is the same behavior as for a damaged file.
- **An entry that is deleted by hand** loses its secrets from the Hub. Its record stays, so the entry is still known if it comes back. `uninstall` deletes both.
- **The lock** is the file `relay.json.lock`. It exists only for milliseconds. If the process is killed in this moment, the next command names the file to delete.
- **A secret with the name `__proto__`** is accepted, but the MCP does not start after the next load. Nothing leaks.

## Checks

| Check | Result |
|---|---|
| All tests, with the database tests also on PostgreSQL 17 | 388 of 388 pass, and 1 is skipped as before |
| `npm run check`, Relay build, Docker image | Pass |
| WebStorm (ENG-09) | Three style warnings in lines that did not change, without an effect on behavior |
| Separate Hub in Docker, Relay from its npm package, and a real MCP client | All pass: new with new (44 checks), new Hub with Relay 0.4.1 (13), Hub 0.4.1 with new Relay (14) |
| Hub and Relay with real data, Cloudflare Tunnel and WorkOS setup | 34 of 34 checks pass |

- **The separate test** used all three transports and typed the secrets in a real terminal. The input was not shown. No secret and no address was in the data or logs of the Hub.
- **The test through Cloudflare** used Streamable HTTP and SSE at the level `url`, and also the new Hub with the old Relay. Existing MCPs came back after each step. After the return to 0.4.1, the Relays, addresses, keys and MCPs were the same as before.

**Not tested:** stdio through Cloudflare, the old Hub with the new Relay through Cloudflare, a change with a login session of the console on a real Hub (only in automatic tests), and Windows.

## Who did what

ClickUp Brain wrote the code of M1 to M4 and did the review. Claude planned the work, checked every result, fixed the findings of the review, and did the real tests.

## Open

- P-256 must be checked in the supported browsers before the console is built (BE-83).
- An MCP from the Hub that is copied to a new name or changed by hand in `mcp.json` can use values from `.env`. This is documented in [the credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md).
