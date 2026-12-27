# Result: manage the MCPs of a Relay from the Hub (phases M1 to M5)

- **Date:** 2026-12-27 13:20 WIB
- **Status:** Finished. Released with 0.5.0
- **Plan:** [2026-12-27-1035-mcp-management-plan.md](2026-12-27-1035-mcp-management-plan.md) (BE-79 to BE-85)

The owner can add, read, change and uninstall MCPs of a Relay with the `hub` CLI or API, for Streamable HTTP, SSE and stdio. It is off until somebody allows it on the Relay machine. The database did not change.

**What a compromised Hub can do:**

| Level | It can | It cannot |
|---|---|---|
| `off` | Call the exposed MCPs | Change an MCP |
| `url` | Also let the Relay connect to addresses in its network, and use and delete MCPs with an address | Run a program, change the level, read `.env`, or use a `.env` value in its own MCP |
| `all` | Everything the OS user of the Relay can do | Nothing is protected. Encryption of secrets does not help |

At every level, it can give out a false public key and read secrets entered after that (BE-80).

## Security review

Claude Fable 5.2 reviewed the code through ClickUp Brain, and Claude Opus checked each finding. Findings 1 to 4, 6 and 7 have a test that fails with the old code.

| # | Finding | Severity | Result |
|---|---|---|---|
| 1 | One very large change stopped the Relay with all MCPs | High | Fixed: maximum name length, an unsendable answer only closes the connection |
| 2 | Without `hub-mcps.json`, or after an entry left `mcp.json` for a moment, a Hub MCP got `.env` values | High | Fixed, see below |
| 3 | `relay management off` could be lost on a Hub key change at the same moment | Medium | Fixed with a lock |
| 4 | A change without an answer in 15 s could run later, after re-exposing | Low | Fixed: the Hub closes the connection, and the Relay does not start a change of a closed connection |
| 5 | After a power loss, a private file or `mcp.json` could be empty | Low | Fixed: written to disk before replacing. Not tested with a real power loss |
| 6 | An old backup could raise the level without a question | Low | Fixed: a restore never raises it, and names the skipped level |
| 7 | No limit for waiting changes | Low | Fixed: at most 20, as in the Hub |
| 8 | A change does not keep another owner, group or ACL of `mcp.json` | Low | Not changed: the Relay and `mcp.json` belong to the same OS user |

## Behavior to know

- `relay.json` records that `hub-mcps.json` must exist (`hubMcpsSaved`). If it is missing, MCPs with references do not start, and the Hub cannot change MCPs. The log says how to repair it, as for a damaged file.
- An entry deleted by hand loses its Hub secrets, but its record stays, so it is known if it returns. `uninstall` deletes both.
- The lock file `relay.json.lock` exists for milliseconds. If the process is killed then, the next command names the file to delete.
- A secret named `__proto__` is accepted, but the MCP does not start after the next load. Nothing leaks.

## Checks

All passed: 388 tests (1 skipped) with PostgreSQL 17, `npm run check`, Relay build and Docker image. A separate Hub with the npm Relay and a real client: new with new (44 checks), new Hub with Relay 0.4.1 (13), Hub 0.4.1 with new Relay (14), with all three transports, secrets typed hidden, and no secret or address in Hub data or logs. Through a real Cloudflare Tunnel and WorkOS (34/34): Streamable HTTP and SSE at `url`, and new Hub with old Relay. After return to 0.4.1, Relays, addresses, keys and MCPs were unchanged.

WebStorm (ENG-09): three older style warnings.

**Not tested:** stdio and old Hub with new Relay through Cloudflare, a change with a console login session on a real Hub, and Windows.

## Open

- Check P-256 in the supported browsers before the console is built (BE-83).
- A Hub MCP that is copied to a new name or edited by hand in `mcp.json` can use `.env` values. See [the credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md).
