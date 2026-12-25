# Infrastructure: backups and updates

- **Date:** 2026-12-25 19:01 WIB
- **Scope:** How the Hub and Relay are backed up, restored and updated, MVP
- **Supersedes:** none. Extends BE-14, BE-26 and BE-27
- **Extended by:** INF-07 in [2026-12-26-0500-infrastructure-backup-details.md](2026-12-26-0500-infrastructure-backup-details.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (parts of INF-03)

## Context

These things cannot be recreated:

| Where | What | If lost |
|---|---|---|
| Hub | SQLite database | Access rules, API keys and settings are gone |
| Hub | Encryption key (BE-11) | Saved integration secrets must be entered again |
| Hub | Key pair (BE-26) | Every Relay must be paired again |
| Relay | `mcp.json`, MCP secrets, endpoint approvals, key pair | The Relay must be set up again |
| Host runner | Approvals, key pair | Host MCPs must be approved and the runner paired again |

> **Superseded by BE-53 (2026-12-26):** There is no host runner and there are no approvals. The Relay row is only `mcp.json`, `.env` and the key pair.

## Decisions

### INF-03. Automatic local backups, a backup before updates, and an export command

**Status:** Accepted, partly superseded by BE-53 and BE-54

**Decision:**
- **Daily:** the Hub makes a backup of its database and keeps the last 7.
- **Before an update changes the database:** the Hub makes an extra backup first. If the backup fails, the update stops and the old data stays unchanged.
- **Export:** `hub backup export` writes one file with everything needed to restore the Hub. The Relay has the same command.
- **Updates are manual:** change the version in the Compose file, then run `docker compose pull` and `docker compose up -d`.

  > **Superseded by BE-54 (2026-12-26):** This is true for the Hub. The Relay is updated with npm, then `relay start`.

**Rules:**
- Use SQLite's own backup function. Never copy the database file while the Hub is running.
- An export contains the database and the encryption key together, so it is always encrypted with a password that the owner chooses. Use a trusted library (ENG-03).
- Daily backups do not contain the encryption key.
- Each export command has a matching restore command. Restoring is tested automatically, because an untested backup is not reliable.
- A Hub works with Relays that are one minor version behind. If a Relay is too old, the Hub shows a clear message.

**Alternatives rejected:**
- Only a manual command: easy to forget.
- Automatic upload to cloud storage: another integration to build and secure. It can be added later.

**Consequences:**
- Daily backups are on the same machine, so they do not help if the disk fails. The owner must copy an export to another place.
- If the export password is lost, the export cannot be opened.
- Host runner approvals are not in any export. They are approved again after a restore, because they must be confirmed on that machine (BE-17).

  > **Superseded by BE-53 (2026-12-26):** There are no approvals.
- If the Hub moves to another database (BE-14), that database needs its own backup method.
