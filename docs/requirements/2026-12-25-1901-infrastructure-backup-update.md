# Infrastructure: backups and updates

- **Date:** 2026-12-25 19:01 WIB
- **Scope:** How the Hub and Relay are backed up, restored and updated, MVP
- **Related:** INF-07 (details), BE-14, BE-26, BE-27, BE-58, BE-83

## Context

These things cannot be recreated:

| Where | What | If lost |
|---|---|---|
| Hub | SQLite database | Access rules, API keys and settings are gone |
| Hub | Encryption key (BE-11) | Saved integration secrets must be entered again |
| Hub | Key pair (BE-26) | Every Relay must be paired again |
| Relay | `mcp.json`, `.env`, `hub-mcps.json` (BE-83), key pair | The Relay must be set up again |

## Decisions

### INF-03. Automatic local backups, a backup before updates, and an export command

**Status:** Accepted

**Decision:**
- **Daily:** the Hub makes a backup of its database and keeps the last 7.
- **Before an update changes the database:** the Hub makes an extra backup first. If the backup fails, the update stops and the old data stays unchanged.
- **Export:** `hub backup export` writes one file with everything needed to restore the Hub. The Relay has the same command.
- **Updates are manual.** For the Hub, change the version in the Compose file, then run `docker compose pull` and `docker compose up -d`. For the Relay, see BE-58.

**Rules:**
- Use SQLite's own backup function. Never copy the database file while the Hub is running.
- An export contains the database and the encryption key together. So it is always encrypted with a password that the owner chooses, through a trusted library (ENG-03).
- Daily backups do not contain the encryption key.
- Each export command has a matching restore command. Restoring is tested automatically, because an untested backup is not reliable.
- A Hub works with Relays that are one minor version behind. If a Relay is too old, the Hub shows a clear message.

**Alternatives rejected:**
- Only a manual command: easy to forget.
- Automatic upload to cloud storage: another integration to build and secure. It can be added later.

**Consequences:**
- Daily backups are on the same machine, so they do not help if the disk fails. The owner must copy an export to another place.
- If the export password is lost, the export cannot be opened.
- If the Hub moves to another database (BE-14), that database needs its own backup method.
