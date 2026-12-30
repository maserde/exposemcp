# Rotate keys and recover from a leak

A planned change and a stolen key need different steps. A planned change is one command. After a theft, the old key can no longer prove anything, so the parts must be connected again.

## First step for each leak

| What leaked | First step |
| --- | --- |
| API key | `hub keys revoke <name>`, then create a new one |
| Token of an app, or a lost device | `hub clients revoke <name>` |
| Account of a person | `hub users remove <email>` |
| Session cookie of the owner | Run `hub setup` again with the same values, then log in |
| Session cookie of a user | Remove the user with `hub users remove <email>` to stop access. This also blocks their apps. Review access before adding them again |
| Unused pairing token | Wait 15 minutes, then pair with a new token |
| Key of a Relay | [Pair the Relay again](#stolen-key-of-a-relay) |
| Key of the Hub | [Create a new key](#stolen-key-of-the-hub) and pair every Relay again |
| Encryption key and database | [Replace all integration secrets](#stolen-encryption-key) |
| Login provider, Cloudflare or Loki secret | Replace it at the service, then use the matching [integration command](../reference/hub-cli.md#setup-and-integrations) |
| Tunnel token | Change it in Cloudflare, then run `hub addresses repair` |
| MCP secret | Replace it at its service, then in `.env` or with `hub mcps edit <mcp> --secret <NAME>` |
| Export and its password | Treat every credential inside as leaked |

## Planned change

Use these commands only while the old key is still secret:

```bash
hub identity rotate
npx @exposemcp/relay identity rotate
```

The old key signs the new one, so no new pairing is needed. A Relay that was offline follows the changes at its next connection. This works for up to 100 missed changes of the Hub key.

## Stolen key of a Relay

> [!WARNING]
> Do not rotate a stolen key. The thief has the old key too, and can sign a new key with it.

1. On the Hub, create a new token: `hub relays pair home`
2. On the machine of the Relay, pair again: `npx @exposemcp/relay pair https://hub.example.com`

From this moment, the old key does not work. The MCPs and the access rules stay. The management level is `off` again.

If you cannot pair now, `hub relays remove home` stops the key at once. This also deletes the MCPs of this Relay in the Hub and all access to them.

## Stolen key of the Hub

### 1. Create a new key

```bash
docker compose stop hub
docker compose run --rm hub mv /data/hub-identity.json /data/hub-identity.stolen.json
docker compose run --rm hub hub identity create
docker compose up -d --no-build
```

### 2. Pair every Relay again

Run `hub relays pair <name>` and then `npx @exposemcp/relay pair <hub address>` for each one. A Relay trusts the stolen key until you do this.

### 3. Clean up

Delete `hub-identity.stolen.json`. Make a new export and delete the old ones, because they contain the stolen key.

If a Relay had the management level `all`, treat every secret of its user as leaked.

Whoever could read `hub-identity.json` could probably also read `encryption-key.json` in the same folder. Then follow the next section too.

## Stolen encryption key

With the database and this key, somebody can read all integration secrets.

### 1. Replace the secrets at their services

Replace the WorkOS API key or the Keycloak or OIDC client secret. Replace the Cloudflare token and any Loki password. Revoke exposed logins at the provider too. The database also holds encrypted provider refresh tokens and the OAuth signing key.

### 2. Create a new encryption key

```bash
docker compose stop hub
docker compose run --rm hub rm /data/encryption-key.json
docker compose run --rm hub hub encryption create
docker compose up -d --no-build
```

This removes saved settings, integration credentials and recorded inputs. The Hub retains the provider identity, so use the same provider and issuer for setup.

### 3. Set up the Hub again

Run `hub setup` for the [same login provider and issuer](../configuration/login-providers.md), then `hub integrations set cloudflare`. If a command reports `public_address_incomplete`, run `hub addresses repair`. Then log in as the owner, and set up Loki again if you use it.

### 4. Delete old exports

They contain the old key.

Relays, users, clients and API keys stay.

## Lost key files

A lost key is not a leak, but the Hub never replaces a key silently. It stops and tells you what to do:

| Lost file | Repair |
| --- | --- |
| `hub-identity.json` | Restore an export, or run `hub identity create` and pair every Relay again |
| `encryption-key.json` | Restore an export, or run `hub encryption create` and set up the Hub again |
| `relay.json` on the Relay | `hub relays pair <name>`, then pair again |
