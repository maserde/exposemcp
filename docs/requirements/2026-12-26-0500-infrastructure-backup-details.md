# Infrastructure: details of backup and restore

- **Date:** 2026-12-26 05:00 WIB
- **Scope:** How INF-03 is built in the Hub and in the Relay
- **Related:** [INF-03](2026-12-25-1901-infrastructure-backup-update.md)

## Decision

### INF-07. Format, places and rules of backups

**Status:** Accepted

**Backups in the Hub:**
- They are in `/data/backups`, readable only by the Hub.
- **Daily:** `daily-<date>.sqlite` in UTC. The Hub checks at the start and every hour. The newest 7 stay.
- **Before an update:** `before-update-<time>.sqlite`, only when the database will change. The newest 7 stay.

**Export:** an `.age` file, encrypted with [`age-encryption`](https://github.com/FiloSottile/typage) and a password of at least 12 characters. The password is never an argument of a command. Logs are not part of an export.

**Restore:**
- **Hub:** only while the Hub is stopped. It accepts an export, or a `.sqlite` backup when the keys still exist.
- **Relay:** also while the Relay runs. It reads the new files by itself.
- Existing data is replaced only with `--replace`. The old files move to `before-restore-<time>` and are never deleted automatically.
- Password, format, keys and database are checked before anything changes. An error in the middle puts the old files back.
- An MCP that cannot start on the new machine does not stop the restore. The Relay shows a warning with its name.

**Risks:**
- **Access that was removed after the backup is active again after a restore.** The Hub says this after each restore.
- Automatic backups are on the same disk as the Hub. Only an export that is copied to another place helps when the disk is lost.
- A loss of power in the middle of a restore is not handled automatically. The old files are then in `before-restore-<time>`.
