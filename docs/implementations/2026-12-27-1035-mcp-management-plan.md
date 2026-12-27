# Implementation plan: manage the MCPs of a Relay from the Hub

- **Date:** 2026-12-27 10:35 WIB
- **Status:** Accepted (2026-12-27). All phases finished, see the [result](2026-12-27-1320-mcp-management-result.md)
- **Scope:** Relay, Hub API and `hub` CLI. The console pages are not included
- Related: BE-79 to BE-85 in [the decisions](../requirements/2026-12-27-1035-backend-mcp-management.md)

## Rules used

- Every commit builds and passes (ENG-08).
- Test every new route through the local socket and a console session: owner, listed user, old login and no login (BE-81).
- An old Relay with a new Hub, and a new Relay with an old Hub, keep working.
- Tests check that no secret, address or command is in the logs, audit log or database of the Hub.
- M1 to M4 are released together, so no version offers a level without its protections.

## Phases (all finished 2026-12-27)

The API, levels, secrets and commands are in BE-79 to BE-85. Below are only the details that the decisions do not name.

### M1: level and support

The level is in the pairing file (`off` for existing files), set with `relay management`, and shown as `managementLevel` in `hub relays list`. The Relay reads the level again from the pairing file directly before each change.

### M2: URL MCPs without secrets

- The `revision` uses a random key that is new at each Relay start, so the Hub cannot guess secrets from it. After a restart, read the entry again.
- `hub-mcps.json` shows which entries came from the Hub.
- `relay_change_failed` (502): the Relay refused or could not write the change, and nothing changed.
- Names in `mcp.json` that are whole numbers, such as `9`, can move. Other names keep their order.

### M3: encrypted secrets

- Two files change on an edit. `hub-mcps.json` keeps the old and new version until `mcp.json` is replaced, so an entry from the Hub never gets a value from `.env`. The next load cleans up.
- **Damaged `hub-mcps.json`:** entries with references do not start. Others start, and running MCPs are not stopped.
- **Local edit of a Hub entry:** with the same address, it can use its Hub secrets and `.env` values. With another address, only `.env` values.
- **References** are allowed in headers, and in an address only after host and port. `Authorization`, `Proxy-Authorization`, `Cookie` and `X-API-Key` headers are refused without a reference. For other headers, the Relay cannot know if a plain value is secret.
- With a new address, every secret must be entered again, at `url` and `all`.
- A missing secret is `validation_failed` (422) with the names.
- The Relay does not log text from an MCP with an address that uses Hub secrets, because the MCP could repeat a secret in another form.

### M4: command MCPs

- References are allowed in `args` and `env` values, not in `command`. A secret for a command cannot be used for an address, or the other way.
- A changed command keeps its secrets. Only a change between command and address needs every secret again (at `all`, a compromised Hub can read them anyway, BE-79).
- Plain values in `args` and `env` are accepted, and the Hub can see them.
- A damaged `mcp.json` entry can be seen as hidden and uninstalled at level `all`.
- Lowering the level from `all` to `url` does not stop running command MCPs.
- The output of a command stays in the Relay log with secret values replaced. A secret printed in another form, such as Base64, is not replaced.
- Exposed MCPs are hidden before their command changes.

### M5: security review and documentation

Review, real tests, README, Relay README and the [credentials document](../concepts/2026-12-26-2114-credentials-and-usages.md). See the result.

## Risks

| Impact | Risk | Protection |
|---|---|---|
| **High** | A mistake in the level check lets the Hub run commands | The Relay checks the level itself. Tests send forbidden changes directly to it |
| **High** | A failed write damages `mcp.json`, and all MCPs are gone | Check the whole content, then replace the file in one step |
| **Medium** | A local edit and a Hub change overlap | Read the file again directly before writing. A very small gap remains |
| **Medium** | The owner loses the formatting of `mcp.json` | It is written as normal JSON, unknown fields stay. Documented |
