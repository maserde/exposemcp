# Backend: manage the MCPs of a Relay from the Hub

- **Date:** 2026-12-27 10:35 WIB
- **Scope:** Adding, changing and removing MCPs of any Relay through the Hub API and the `hub` CLI
- **Supersedes:** parts of R3, BE-02 and BE-03 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md), and part of BE-53 in [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md). Extends BE-07, BE-11, BE-26, BE-30, BE-69, BE-70 and BE-71
- **Superseded by:** none

**Not built yet.** Until it is, MCPs are changed only in `mcp.json` on the machine of the Relay. The order of the work is in the [plan](../implementations/2026-12-27-1035-mcp-management-plan.md).

## Context

The owner wants to manage the MCPs of all Relays in one place, with strong security. Today, someone must edit `mcp.json` on each machine.

BE-02 and BE-53 forbid this on purpose: an MCP with a `command` runs as the OS user of the Relay, without isolation. Whoever can add one controls that user account.

## Decisions

### BE-79. A Relay allows management by the Hub in two levels, and it is off by default

**Status:** Accepted

**Decision:** Each Relay has a management level. It is set only on the machine of the Relay, and the Relay itself enforces it. The Hub can read the level, but never change it.

| Level | The Hub can manage | A compromised Hub can also |
|---|---|---|
| `off` (default) | Nothing | Nothing new. It can call the exposed MCPs, as before |
| `url` | MCPs with a `url` | Let the Relay connect to addresses in its network |
| `all` | MCPs with a `url` or a `command` | Run programs as the OS user, and read all files and secrets of that user |

**Rules:**
- Existing Relays stay `off` after an update, because their owners accepted that the Hub can never add an MCP.
- Raising the level shows its risks and asks for a "yes", as `relay pair` does (BE-53).
- `mcp.json` stays the only place that defines the MCPs. Local changes still work. The Hub stores no copy of commands, addresses or secrets.
- At the level `url`, a secret from the Hub belongs to one MCP and its address. With a new address, the secret must be entered again. The Hub cannot use secrets that were set on the machine, such as those in `.env`.
- A new MCP is private until the owner exposes it (BE-02).

**Why:** management is central where the owner wants it, and a compromised Hub reaches only the machines that allowed it.

**Alternatives rejected:**
- Always allowed: a compromised Hub controls every Relay machine.
- The Hub proposes and someone approves each change on the machine: safer, but it removes most of the benefit.
- One level for all MCPs: a Relay that only needs URL MCPs would accept the risk of commands.

**Risks:**
- **High, at the level `all`:** a compromised Hub, or a stolen session of the owner, controls the user account of that machine. Encryption of secrets does not prevent this.
- **Medium, at the level `url`:** a compromised Hub can make the Relay send MCP requests to services in its network.

### BE-80. Secrets are encrypted for the Relay before the Hub receives them

**Status:** Accepted

**Decision:** The client of the API encrypts each secret with a public key of the Relay. The Hub only forwards the encrypted value. The Relay decrypts it and stores it on its own machine, in a file that only its OS user can read.

**Rules:**
- The client is the `hub` CLI now and the browser later. The Hub API never accepts a plain MCP secret.
- The encryption uses a standard format and a trusted library (ENG-03).
- The Hub never stores, logs or returns a secret, also not the encrypted value. The API shows only the names of secrets.
- The Relay does not encrypt the stored file again. MCPs run as the same user and could usually read that key too.

**What this protects:**

| Threat | Protected |
|---|---|
| Logs, database or backups of the Hub leak | Yes |
| Somebody reads the traffic at Cloudflare, where TLS ends | Yes |
| A compromised Hub gives out a false public key, or changes the page of the console | No, for secrets that are entered after that |
| A compromised Hub adds a command that reads the secrets | No, at the level `all` |

**Note:** with the CLI, the plain secret is for a moment in the memory of the CLI process, on the machine of the Hub.

### BE-81. The CLI is built first, and the API is ready for the console

**Status:** Accepted

**Decision:** The first client is the `hub` CLI. The API is complete for the console from the start, so that the console needs no change in the backend.

**Ready for the console means:**
- The CLI uses only the REST API (BE-43), with no private route or shortcut.
- The routes work with the session of the owner on the public server, with the same protection against cross-site requests as all other routes.
- Every change needs a recent login (`requireFreshLogin`), except on the local socket.
- All inputs, outputs and error codes are in the OpenAPI document.
- A browser can encrypt with standard Web Crypto. No step needs a function that only Node.js has.
- The API returns everything that a page needs: the level of a Relay, the reason why a change is not possible, and the names of saved secrets.
- Tests use the routes through both the local socket and a console session.

**Not included:** the pages of the console.

## Details

### BE-82. How a change reaches the Relay

**Status:** Accepted (2026-12-27)

| Topic | Decision |
|---|---|
| Set the level | `relay management off\|url\|all`. Without a value, it shows the current level. `--accept-risks` is for scripts |
| Where the level is | In the pairing file. A new pairing sets it back to `off`, so another Hub never inherits it. A key change keeps it |
| Old versions | The Relay reports its level in an optional field of its MCP list. Without the field, the Hub sends no management message, because an old Relay closes the connection for an unknown message. The protocol version stays 1 |
| Proof | The Hub signs each change with its key. The signature covers the whole change, the Relay, a unique ID and the random values of this connection, and expires quickly. So nobody can change it on the way or use it again |
| Order | The Relay checks and writes changes one at a time, in the same queue that loads `mcp.json` |
| Check before writing | The Relay checks the level, the signature and the entry, and reads `mcp.json` again. It replaces the file in one step |
| Old data | Every read returns a `revision`. A change sends it back as `expectedRevision`. If the file changed since then, the answer is 409 `resource_changed` (BE-70) |
| Relay offline | The change fails at once. Nothing is queued |
| Connection lost during a change | The result is unknown. The Hub says so and does not try again. The next MCP list of the Relay shows the real state |

At the level `url`, the Hub also cannot change or remove a `command` MCP, or use its name.

### BE-83. Keys and storage of secrets

**Status:** Accepted (2026-12-27)

| Topic | Decision |
|---|---|
| Format | JWE with `ECDH-ES` and `A256GCM`, through `jose`, which the Hub already uses. **Checked:** version 6.3.1 encrypts and decrypts this on Node.js 24 with a P-256 and with an X25519 key |
| Key type | P-256. **Assumption:** more browsers support it than X25519. Check this before the console is built |
| Lifetime of the key | The Relay creates a new key pair at each start and keeps it only in memory. There is nothing to store, back up or change |
| Trust in the key | The Relay signs the public key with its identity key (BE-26), and the Hub checks this. So it cannot be replaced between the Relay and the Hub |
| Content | The secret, and also the Relay, MCP, address and secret name. The Relay refuses a value that was made for something else |
| Storage | A new private file, `hub-mcps.json`, next to `.env`. It has, for each MCP from the Hub, its last entry and its secrets. The Relay never writes `.env`, because the owner edits it by hand |
| Use | `mcp.json` refers to it as `${NAME}`. These values are found only for their own MCP, and at the level `url` only with the same address |
| Backup | `relay backup export` and `restore` include the new file |

Because the entry in `mcp.json` stays a normal reference, a local change of the address also stops the use of the secret, with a clear error.

### BE-84. API and commands

**Status:** Accepted (2026-12-27)

| Request | Meaning |
|---|---|
| `GET /api/v1/relays/{id}` | Also returns `managementLevel` (`off`, `url`, `all`, or `null` when it is not known) and `encryptionKey` (or `null`) |
| `POST /api/v1/mcps` | Adds an MCP: `relayId`, `name`, `configuration` and `secrets`. Answers 201 with the normal MCP shape |
| `GET /api/v1/mcps/{id}/configuration` | Reads the entry from the Relay, with `revision`. It is never saved in the Hub |
| `PUT /api/v1/mcps/{id}/configuration` | Replaces the entry |
| `DELETE /api/v1/mcps/{id}/configuration` | Removes the entry from the Relay |

- `DELETE /api/v1/mcps/{id}` keeps its meaning: forget an MCP that its Relay no longer offers.
- `PATCH /api/v1/mcps/{id}` does not change.
- `secrets` is a list of `name` and `encryptedValue`.
- Values that may be secrets are hidden. If the entry was written on the machine, the Hub gets only the names of `env` and `headers`, and `url` and `args` are marked as hidden.

| Error code | Status | Meaning |
|---|---|---|
| `relay_management_not_allowed` | 409 | The level of the Relay does not allow this change |
| `relay_management_not_supported` | 409 | The Relay is too old |
| `mcp_name_taken` | 409 | The Relay, or a saved record in the Hub, already uses the name |
| `resource_changed` | 409 | `mcp.json` changed since it was read |
| `secret_not_readable` | 422 | The secret was encrypted for another key, MCP or address. Read the key again and repeat |
| `relay_offline` | 503 | The Relay is not connected |
| `relay_change_unknown` | 502 | The connection ended before the answer |

**Exposure:**
- When the address, `command`, `args` or `env` of an exposed MCP changes, the Hub first hides the MCP. It stays hidden, also if the change fails, until the owner exposes it again. So another program never takes over the access of an old one by accident.
- A name with an old record in the Hub is refused, because the record can still contain exposure and access. The owner removes the old record first.
- Renaming is not possible. A new name is a new MCP, without the old access.

**Commands:** `hub mcps add`, `hub mcps edit`, `hub mcps config` and `hub mcps uninstall`. Secrets are entered through the hidden prompt or stdin (BE-16).

**Uninstall and remove are different steps:**

| | `hub mcps uninstall` (new) | `hub mcps remove` (exists) |
|---|---|---|
| Changes | `mcp.json` on the Relay | Only the saved record in the Hub |
| Result | The Relay stops the MCP and no longer offers it. Its secrets from the Hub are deleted | The Hub forgets the MCP, its tools, exposure and all access to it |
| Stays | The record in the Hub, hidden | Nothing in the Hub |
| Needs | A connected Relay whose level allows it | That the Relay no longer offers the MCP |

- No command is called `delete`, because it does not say where something is deleted.
- `remove` refuses an MCP that the Relay still offers, as today. The message names `uninstall` when the level allows it, and `mcp.json` otherwise.
- `uninstall` says in its result that the record stays, and shows the `remove` command to forget it.
- The help text of each command starts with the place that it changes: "On the Relay" or "In the Hub".
- `uninstall` removes only the entry. It does not delete a program or package from the machine.

**Audit:** each change is recorded with the Relay, the MCP and the kind of change, without the address, command, arguments or secret values. The Relay logs the same with the same `requestId`.

### BE-85. The Hub manages every transport that the Relay supports

**Status:** Accepted (2026-12-27)

**Decision:** MCPs of all transports of BE-07 can be added, read, changed and removed from the Hub, through the API and the CLI.

| Transport | Entry | Level needed | Secrets can be in |
|---|---|---|---|
| Streamable HTTP | `url`, with `type: "http"` (default) | `url` or `all` | `headers`, `url` |
| HTTP+SSE (deprecated, for older MCPs) | `url`, with `type: "sse"` | `url` or `all` | `headers`, `url` |
| stdio | `command`, `args`, `env` | `all` | `env`, `args` |

- The API uses the same fields as `mcp.json`, so there is no second format.
- One set of rules for entries is in `packages/shared`. The Hub uses it for early, clear errors, and the Relay checks every entry again.
- An entry can change to another transport. An exposed MCP is then hidden first, as for a new address (BE-84). A change to or from stdio needs the level `all`.
- Clients always reach the MCP through Streamable HTTP, for every transport.
- WebSocket and Unix sockets stay unsupported, because they are not part of the MCP standard (BE-07). Such an entry is refused with a clear error. A new standard transport is first added to the Relay, and then also here.

**Why:** the owner wants to manage all MCPs in one place. A transport that works only in `mcp.json` would break that.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | **Closed (2026-12-27):** the owner accepted all of them. Original item: Confirm or change the proposed details | BE-82, BE-83, BE-84 |
| 2 | Check P-256 in the supported browsers before the console is built | BE-83 |
