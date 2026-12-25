# Infrastructure: details of backup and restore

- **Date:** 2026-12-26 05:00 WIB
- **Scope:** How INF-03 is built in the Hub and in the Relay
- **Supersedes:** none. Extends INF-03 in [2026-12-25-1901-infrastructure-backup-update.md](2026-12-25-1901-infrastructure-backup-update.md)
- **Superseded by:** none

## Decision

### INF-07. Format, places and rules of backups

**Status:** Accepted. These are the technical details of INF-03

| Topic | Rule |
|---|---|
| Place in the Hub | `/data/backups`, readable only by the Hub |
| Daily backup | `daily-<date>.sqlite` in UTC. The Hub checks at the start and every hour. The newest 7 stay |
| Before an update | `before-update-<time>.sqlite`, only when the database will change. The newest 7 stay |
| Export | `.age` file, encrypted with [`age-encryption`](https://github.com/FiloSottile/typage) and a password of at least 12 characters. It is never an argument of a command |
| Restore in the Hub | Only while the Hub is stopped. Accepts an export, or a `.sqlite` backup when the keys still exist |
| Restore in the Relay | Also while the Relay runs. It reads the new files by itself |
| Existing data | Is replaced only with `--replace`. The old files move to `before-restore-<time>` and are never deleted automatically |
| Checks | Password, format, keys and database are checked before anything changes. An error in the middle puts the old files back |
| MCP that cannot start on the new machine | Does not stop the restore. The Relay shows a warning with its name |

**Consequences:**
- A restore brings back the state of that day. **Access that was removed after the backup is active again.** The Hub says this after each restore.
- The logs are not part of an export.
- Automatic backups are on the same disk as the Hub. Only an export that is copied to another place helps when the disk is lost.
- A loss of power in the middle of a restore is not handled automatically. The old files are then in `before-restore-<time>`.
