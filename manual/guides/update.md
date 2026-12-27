# Update the Hub and the Relay

An update replaces only the program. Your settings, users, clients, keys and integrations stay, because they are in a Docker volume and in the folder of the Relay. You do not need to export or restore anything.

## Update the Hub

The image uses an exact version, so an update always starts with a new `compose.yml`.

```bash
curl -fL -o compose.yml https://github.com/maserde/exposemcp/releases/download/vX.Y.Z/compose.yml
docker compose pull
docker compose up -d --no-build
```

Replace `vX.Y.Z` with a version from the [releases](https://github.com/maserde/exposemcp/releases). There is no `latest` tag for the image. If you changed `compose.yml` yourself, make the same changes in the new file.

## Update the Relay

Run this on the machine of each Relay:

```bash
npx @exposemcp/relay@latest start
```

Run `start` again also after you replaced the Node.js installation, because the service uses the path of Node.js.

## What happens to the database

When a new version changes the database, the Hub first saves a copy as `before-update-<time>.sqlite` in `/data/backups`. If this copy fails, the update stops and the data stays unchanged. The Hub keeps the newest 7 of these copies.

## Go back to the older version

1. Put the old `compose.yml` back.
2. If the update changed the database, restore the copy from before the update:

```bash
docker compose stop hub
docker compose run --rm hub sh -c 'ls /data/backups'
docker compose run --rm hub hub backup restore /data/backups/before-update-TIME.sqlite --replace
docker compose up -d --no-build
```

An older version refuses a database that it does not know. Changes that you made after the update are lost when you restore the copy.

> [!CAUTION]
> Never run `docker compose down -v`. The `-v` deletes the volume with all data, keys and automatic backups.

## Versions of both parts

The Hub and the Relay check a protocol version when they connect. Update both to the same release to be safe.
