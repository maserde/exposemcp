# Update the Hub and the Relay

Keep the Hub data volume and the Relay folder. Read the login changes below before you update.

## Update to 0.7.0: move from WorkOS tokens to Hub tokens

1. **Before updating**, [export the Hub](backup-and-restore.md) and keep the old `compose.yml`. You need the backup to go back.
2. Update the Hub and Relay as described below. Keep your WorkOS login settings. The users list, account links, roles, MCP tool groups and API keys stay. API keys keep working.
3. Everyone signs in to the console once. Reconnect each OAuth app and sign in again. The Hub does not accept old WorkOS tokens. Check the consent page for each MCP. If an app shows no tools after that, remove its connection completely and add it again.
4. Apps of listed people get their allowed access immediately. Apps of the owner connect after **Allow** on the consent page. Other people are refused until you add them to the users list. A remembered app for the same person with exactly the same redirect addresses keeps its access. A matching app name is not enough.
5. Run `hub addresses list`. During address cleanup the Hub removes the MCP addresses it created at WorkOS, not entries you made yourself. Run `hub addresses repair` to finish any remaining cleanup. Keep the Hub login callback.

This update is not a [provider change](../configuration/login-providers.md#change-the-login-provider-or-its-address). To roll back, restore the pre-update backup with the old version as described below.

## Update to 0.8.0: apps connect without approval

This applies when you update from 0.7.0 or older. Apps of people who are not on the users list stop working, also when you approved them before. The update deletes all apps that wait for approval. Apps of the owner and of listed people keep their access and limits.

1. **Before updating**, run `hub clients list`. Find the apps of people who are not the owner.
2. Add each of these people, for example `hub users allow person@example.com --mcp time`. Use their email and the MCP that they need.
3. Update the Hub and Relay as described below. The apps of the people that you added work again.

The same update adds [one link for an MCP tool group](connect-ai-apps.md#use-one-address-for-several-mcps). It is off until you turn it on.

In scripts, note one change: the `hub` options that take several values now split them at commas. For a tool with a comma in its name, use the tool ID.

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
