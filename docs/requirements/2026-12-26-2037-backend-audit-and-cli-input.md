# Backend: complete audit log and strict CLI input

- **Date:** 2026-12-26 20:37 WIB
- **Scope:** Owner changes in the audit log, and the options of the Hub CLI
- **Supersedes:** none. Extends BE-11, BE-22 and BE-27
- **Superseded by:** none

Both decisions are fixes from the [refactoring plan](../implementations/2026-12-26-1906-code-audit-and-refactoring-plan.md).

## Decisions

### BE-71. The audit log records what was saved

**Status:** Accepted (as C-BUG-06 and B-BUG-05 in the plan)

**Decision:** Every saved change has exactly one entry in the audit log, also when a later step fails.

- A change that is saved, but whose public address is not ready, answers 502 `public_address_incomplete` and is recorded.
- A change that is refused before the save is not recorded.
- A key change of a Relay is recorded as `relay_key_changed` with the new actor `relay` and the ID of the Relay.
- A new Hub key that is made offline is recorded as `hub_identity_created`.
- No entry contains a key or another secret.

**Why:** The audit log must answer who changed what. Before, it followed the answer of the request, so a new Cloudflare token could be active without an entry.

**Consequence:** A new route that can fail after the save must mark the change as saved with `markOwnerChangeSaved`.

### BE-72. A CLI command refuses input that it does not use

**Status:** Accepted (as C-BUG-05 in the plan)

**Decision:** Each command of the Hub CLI names its options and the number of its arguments. Another option, one more argument, or a second value for a single option is an error, and nothing is changed. `--json` and `--help` work everywhere.

**Why:** Before, the CLI ignored such input and reported success. The owner could believe that a limit was active when it was not.

**Consequence:** A script that passes an option without effect now fails. All commands in the README and the help texts still work.
