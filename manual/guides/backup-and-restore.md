# Back up and restore

The Hub copies its database every day, but these copies are on the same disk. Make an export to protect against a lost disk, or to move the Hub to another machine. Export again after a big change, such as a new Relay or integration.

## What each backup contains

| Backup | Contains | Does not contain |
| --- | --- | --- |
| Daily copy, the newest 7 | The database | The encryption key and the key of the Hub |
| Copy before an update, the newest 7 | The database | The same |
| `hub backup export` | The database and both key files | Activity list and logs |
| Relay `backup export` | `mcp.json`, `.env`, `hub-mcps.json` and the pairing | Logs |

An export or restore needs about 400 MB of free memory for a short time. The file format uses this memory on purpose, to make guessing the password expensive.

## Export

### 1. Export the Hub

```bash
docker compose exec hub hub backup export
```

Choose a password with at least 12 characters. The command prints a `docker compose cp` command. Run it to copy the file out of the container.

### 2. Export each Relay

Run this on the machine of the Relay:

```bash
npx @exposemcp/relay backup export relay-backup.age
```

### 3. Store them safely

Keep the files away from both machines, and keep the passwords in a different place than the files.

> [!WARNING]
> Without the password, nobody can open an export, also not you. With the file and the password, somebody has all keys and secrets.

## Restore the Hub

The Hub must be stopped. Replace `hub-backup.age` with your file.

```bash
docker compose stop hub
docker compose run --rm -T hub sh -c 'umask 077; mkdir -p /data/backups && cat > /data/backups/restore.age' < hub-backup.age
docker compose run --rm hub hub backup restore /data/backups/restore.age
docker compose up -d --no-build
```

If the Hub already has data, the command stops. Add `--replace` after the file name to replace it. The old files are moved to a folder `before-restore-<time>` in `/data/backups`.

The command checks the file, the keys and the database before it replaces anything. It clears console sessions from the restored database. Everyone must sign in to the console again. Check that the login provider in the backup still accepts the saved credentials.

> [!CAUTION]
> A restore can bring back revoked clients and keys, removed roles, or old role assignments. After the restart, check `hub clients list`, `hub keys list`, `hub roles list` and `hub users list`. This also applies to daily copies.

### Restore a daily copy

A daily copy works only with the key files that are still in `/data`:

```bash
docker compose stop hub
docker compose run --rm hub sh -c 'ls /data/backups'
docker compose run --rm hub hub backup restore /data/backups/daily-2026-12-20.sqlite --replace
docker compose up -d --no-build
```

## Restore a Relay

```bash
npx @exposemcp/relay backup restore relay-backup.age
```

The Relay can stay running. Add `--replace` only if you want to replace existing settings and keys.

A restore never raises the management level. If the export had a higher level, the command tells you how to set it again.

## Move to another machine

### 1. Export on the old machine

Then stop the old Hub with `docker compose stop`, or the old Relay with `npx @exposemcp/relay stop`.

### 2. Restore on the new machine

For the Hub, put the same `compose.yml` into a new folder first. For the Relay, run `backup restore` and then `start`.

### 3. Check the connection

Run `hub relays list` and `hub addresses list`. Run `hub addresses repair` if something is missing.

> [!WARNING]
> Do not run two copies with the same identity at the same time. Two Relays with one key replace the connection of each other again and again.
