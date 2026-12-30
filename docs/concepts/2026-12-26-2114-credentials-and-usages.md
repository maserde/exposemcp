# Credentials and their usages

- **Scope:** Every key, token, password and cookie in ExposeMCP: what it is for, where it is, and what to do if it leaks
- **Kind:** Explanation, not a decision. If it differs from `docs/requirements/`, the decision is right

## In short

ExposeMCP has no master password. Each credential proves one thing to one receiver and works only on its own arrow. For example, an API key cannot open the console API, and the Hub key cannot call a tool as a client.

```mermaid
flowchart LR
    App[AI app] -- "1. access token" --> Hub
    Script -- "2. API key" --> Hub
    Browser[Browser of the owner or a listed user] -- "3. session cookie" --> Hub
    Hub <-- "4. Hub key and Relay key" --> Relay
    Relay -- "5. MCP secrets" --> MCP[MCP server]
    Hub -- "6. integration secrets" --> Ext[Login provider, Cloudflare, Loki]
```

`hub …` means `docker compose exec hub hub …`, and `relay …` means `npx @exposemcp/relay …`.

- **Key pair** (Hub key, Relay key): the private key signs, the public key only checks. The public key is not secret.
- **Bearer secret** (API key, access token, pairing token, integration secrets): whoever has the text can use it.
- **Hash** (API key and pairing token in the database): can check a secret, but not show it again.
- **Encryption** (integration secrets, login cookies, tool inputs in the audit log, exports): can be read again with the key.
- **A signature is not encryption.** The key pairs prove who is talking and do not hide messages. HTTPS protects them on the way, but ends at Cloudflare, so Cloudflare can read them.

## All credentials

| Credential | Proves or protects | Where it is | How long it works |
|---|---|---|---|
| Hub key pair | "I am your Hub" | Hub: `hub-identity.json`. Relays have only the public key | Until changed |
| Relay key pair | "I am this Relay" | Relay: `relay.json`. The Hub has only the public key | Until changed or the Relay is removed |
| Pairing token (`pair_…`) | "The owner allows this Relay" | Shown once. The Hub has only its hash | 15 minutes, one use |
| Encryption key | The saved secrets of the Hub | Hub: `encryption-key.json` | Until replaced |
| Session password | Signs console session IDs | Hub database, encrypted | Replaced by setup or a provider change |
| Session cookie | Signed ID for a console session | Browser. The Hub stores the ID hash and encrypted session data | At most 30 days after login or the last successful provider check |
| Login cookie | Connects the provider answer to this browser | Browser, encrypted | 10 minutes |
| OAuth signing key | Signs app tokens, separate from the Relay-facing Hub key | Hub database, encrypted | While the Hub uses this signing key |
| Hub access token | One app and one address: an MCP or a group link | AI app | 10 minutes at most, only with a live grant |
| Hub refresh token | Renew the app's access | AI app. The Hub looks up a hashed ID | 30 days per token, rotated on renewal, subject to the grant |
| Provider refresh token | Check a console or app login at the provider | Hub database, encrypted | Until replaced or refused, or the login ends |
| Keycloak or own OIDC client secret | Authenticate the Hub to the provider and any configured invitation endpoint | Hub database, encrypted | Set by the provider |
| API key (`mcpk_…`) | "I am this script" | Script. The Hub has only its hash and last 4 characters | Until its end date, 1 to 3650 days |
| WorkOS API key | Use of your WorkOS account | Hub database, encrypted | Set by WorkOS |
| Cloudflare API token | Manage the tunnel and DNS records | Hub database, encrypted | Set by Cloudflare |
| Tunnel token | Lets `cloudflared` open the tunnel | File in the `tunnel` volume | Until changed in Cloudflare |
| Loki password (optional) | Send logs | Hub database, encrypted | Set by Loki |
| MCP secrets | Let a Relay or MCP use services such as Grafana | Relay: `.env`, `mcp.json` or its environment. Entered on the Hub: `hub-mcps.json` | Set by the service |
| Encryption key pair of a Relay | Only this Relay can read a secret entered on the Hub | Relay: only in memory. The Hub has only the public key while the Relay is connected | Until the Relay restarts |
| Backup password | An export file | Only with you | As long as the export exists |

The Hub and the Relay create their key files readable only by their own user. You create `.env` and `mcp.json` yourself, so run `chmod 600` on both.

## Between Hub and Relay

Each side has its own key pair (BE-26) and never sends the private key. Both sign at every connection, and each old key signs its own next key.

### Pair a new Relay

1. `hub relays create home` shows a pairing token. The Hub saves only its hash.
2. `relay pair https://hub.example.com` asks for the token. The Relay creates its key pair and sends the token and its **public** key over HTTPS.
3. The Hub checks that the token is known, unused and not older than 15 minutes. It saves the Relay public key and answers with its own **public** key, which the Relay saves.

### A paired Relay connects

This happens at every start and after every lost connection. No secret is sent.

1. The Hub sends a random value A.
2. The Relay sends a random value B, and signs A and B with the Relay key.
3. The Hub checks this with the saved Relay public key, then signs A and B with the Hub key and adds the newest key changes.
4. The Relay checks this with the saved Hub public key.

New random values stop a copied answer. Each signature is also valid for only a short time.

### Planned change of a key

Only while the old private key is still secret. The old key signs the new one.

- **Relay key:** `relay identity rotate`. The Hub replaces the public key at once. The Hub key does not change.
- **Hub key:** `hub identity rotate`. The Hub keeps a list of changes (key 2 signed by key 1, key 3 signed by key 2). At the next connection, a Relay follows the list and saves the new key after the Hub also signed the random values with it. So a Relay can follow several changes at once.
- **Limit (BE-73):** the Hub sends only the newest 100 changes. A Relay that missed more than 100 must be paired again. Other Relays are not affected.

### A private key was stolen

**Do not rotate a stolen key.** The thief can sign their own "new key" with it. Only a new pairing is safe, because it needs a token from you.

| Stolen key | What the thief can do | What they still need |
|---|---|---|
| Hub key | Act as your Hub, call the tools of your Relays, and change their MCPs as far as their management level allows | Control of the address of your Hub, because a Relay connects only there |
| Relay key | Act as this Relay: receive its tool calls and send false results | Nothing else |

**Stolen Relay key:**

1. Run `hub relays pair <name>` on the Hub.
2. Run `relay pair <hub address>` on the Relay host and enter the token. Settings and access rules stay.

The old key works until step 2. If you cannot do this now, `hub relays remove <name>` stops it at once, but also deletes the MCPs of this Relay and all access to them.

**Stolen Hub key:**

1. Create a new key while the Hub is stopped:

   ```sh
   docker compose stop hub
   docker compose run --rm hub mv /data/hub-identity.json /data/hub-identity.stolen.json
   docker compose run --rm hub hub identity create
   docker compose up -d --no-build
   ```

2. For **every** Relay, run `hub relays pair <name>` and then `relay pair <hub address>`. A Relay trusts the stolen key until it is paired again.
3. Delete `hub-identity.stolen.json`. Make a new export and delete the old ones, because they contain the stolen key.

If somebody could read `hub-identity.json`, they could probably read `encryption-key.json` in the same folder. Then follow the steps for the encryption key too.

## From a client to the Hub

### A person connects an AI app

1. The app calls the address of an MCP or of a [group link](../requirements/2026-12-30-1255-backend-mcp-group-link.md) without a token. The Hub answers where to log in.
2. The app registers at the Hub or presents a metadata document. The login provider checks the person. The Hub asks for consent and issues the app an access token and, if supported by the client, a refresh token.
3. The Hub checks its signature, issuer, expiry, exact address, client, scope and live grant on each request.
4. The Hub looks up what this person and app may use. A valid token alone gives no access. A group link gives none either: it shows only tools that are in the group and allowed for the caller.

The Hub never sees the password of the person. `hub clients revoke <name>` blocks one app, and `hub users remove <email>` blocks all apps of a person. Both work at once, also while the token is still valid.

The Hub checks the provider login on renewal, with a short [check cache and refresh token reuse window](../../manual/reference/limits.md#login). Refusal ends the grant. An outage stops renewal but allows retry. API keys do not use the provider.

### A person disconnects an app

A listed person can disconnect their own app through the API. The Hub ends its grants and records the disconnect time locally. The app cannot renew or use the old tokens. A new login can reconnect it but cannot undo an owner block.

### A script uses an API key

1. `hub keys create report --days 90 --mcp grafana` shows the key once.
2. The script sends it as `Authorization: Bearer mcpk_…`.
3. The Hub hashes it and finds the key, its end date and its allowed tools.

## The console login

### The owner

1. The Hub asks the login provider for a fresh sign-in. A short-lived **login cookie** ties the answer to this browser.
2. The first login connects the account with the verified owner email. After that, only this account ID is accepted as owner.
3. The browser gets a signed **session cookie** only for the Hub host. When a check is due after 10 minutes, the next session request checks the provider login. Refusal deletes the session. An outage returns `503` and keeps it.
4. Important changes need a login from the last 10 minutes: integration secrets, users, MCP tool groups, and the configuration of MCPs on a Relay. The CLI is exempt.

### A user

A listed person uses the same login page. Their built-in role stays `user`. They can read their own data and disconnect their own apps. A custom role adds management actions, not MCP tool access. There are no console management pages yet; a person with a custom role uses the API.

The Hub checks the list and role at every request. Role edits and assignment changes count from the next request. After `hub users remove <email>`, the session stops at the next request. It stays stopped if the person is added again, because the sign-in must be newer than the list entry.

**If the session cookie of a user leaks:** run `hub users remove <email>` to stop access. This also blocks their apps. Secure the account before adding the person again. Review each blocked app before unblocking it with `hub clients approve`.

### The CLI

The `hub` command needs no password. It uses the data folder and a local socket file in it (BE-43). **Whoever can run commands in the Hub container controls the Hub**, so protect the account that manages Docker on that machine.

## The encryption key

The encryption key is **not** the Hub key. It only hides data in the database and audit log, and only the Hub uses it. If it is lost, enter the saved secrets again. It is outside the database, so a copied database or a daily backup does not show the integration secrets.

**If it is stolen together with the database**, the thief can read integration secrets, provider refresh tokens and the OAuth signing key. Replace secrets and revoke exposed logins at the provider first. Then create a replacement encryption key. This removes saved settings except the provider identity. It also deletes the recorded tool inputs:

```sh
docker compose stop hub
docker compose run --rm hub rm /data/encryption-key.json
docker compose run --rm hub hub encryption create
docker compose up -d --no-build
```

Repeat [setup for the same provider and issuer](../../manual/configuration/login-providers.md), then run `hub integrations set cloudflare`. Log in as the owner and set up Loki again if you use it. Relays, users, clients and API keys stay. Delete old exports because they contain the old key.

## MCP secrets on the Relay

An MCP secret, for example a Grafana token, is stored only on the Relay (BE-02).

### Set on the machine of the Relay

1. Write `GRAFANA_TOKEN=…` in `~/.exposemcp/.env`.
2. Use `${GRAFANA_TOKEN}` in `mcp.json`, in `env` or `args` of a command, or in `url` or `headers` of an address. The Relay fills it in when it starts or calls the MCP.

An MCP that runs as a command gets only the values written in its own entry. **This is not isolation:** it runs as your user and can still read `.env`. Run only MCPs that you trust.

### Entered on the Hub

This needs `relay management url` or `relay management all`, set on the machine of the Relay (BE-79).

1. `hub mcps add grafana … --header 'Authorization: Bearer ${GRAFANA_TOKEN}'` asks for `GRAFANA_TOKEN` without showing it.
2. The Relay has sent its public encryption key, signed with the Relay key. The Hub checks that signature.
3. The command encrypts the secret for this Relay, MCP, address and name. The Hub only passes it on and never saves or logs it. It signs the change with the Hub key.
4. The Relay checks the level, signature and entry, decrypts the secret, and saves it in `hub-mcps.json`, readable only by its own user. `mcp.json` has only the name.

**The two ways do not mix:** an MCP from the Hub cannot use a value from `.env`, and its secret works only for this MCP and address. A new address needs the secret again.

`hub-mcps.json` also tells the Relay which MCPs came from the Hub. If it is missing or damaged, MCPs with a reference such as `${TOKEN}` do not start. If you delete such an MCP in `mcp.json`, its secrets are deleted, but the Relay still remembers where it came from.

These actions on the machine remove this protection, so check the address of the MCP first:

- copying an MCP from the Hub to a new name, or `mcp.json` alone to another machine
- changing an MCP from the Hub by hand
- going back to a Relay version that does not know `hub-mcps.json`

**What the encryption does not prevent:** a compromised Hub can give the command a false key and read secrets entered after that. At the level `all`, it can also run a program that reads all secrets of the user.

## Backups and logs

The audit log records the ID and email of the person who makes a management change through the console API. Local CLI changes have no person ID or email. An assignment also records the role ID or `null` when removed.

| File | Contains | Protected by |
|---|---|---|
| Daily database copy of the Hub | Database with hashes and encrypted secrets, no key files | File rights |
| `hub backup export` | Database, encryption key and Hub key | Backup password |
| `relay backup export` | `mcp.json`, `.env`, `hub-mcps.json` and `relay.json` | Backup password |

- The backup password has at least 12 characters and is not saved anywhere. Without it, an export cannot be opened. **With an export and its password, somebody has everything**, so keep them apart.
- A restore clears console sessions but can bring back revoked access. Check clients, users, roles and keys after a restore.
- Known secret fields are masked in application and audit logs, and secrets of an MCP are masked in its error messages.
- Tool inputs are saved only after `hub mcps log-inputs <mcp> on`. They are encrypted on the Hub, but sent **decrypted** to Loki if you use it. They can contain secrets that a person typed.

## Which steps for which leak

The Hub tests a new integration secret before it saves it, and later shows at most its last 4 characters.

| What leaked | Steps |
|---|---|
| API key | `hub keys revoke <name>`, then create a new key. A revoked key never becomes active again |
| Token of an app, or a lost device | `hub clients revoke <name>` |
| Account of a person | `hub users remove <email>` |
| Session cookie of the owner | `hub setup` again with the same values. The new session password stops every old cookie. Log in again, because setup also forgets which account is the owner |
| Session cookie of a user | See [A user](#a-user) |
| Unused pairing token | Wait until its 15 minutes are over, then pair the Relay with a new token. This also removes a key that a thief may have added |
| Relay key or Hub key | See [A private key was stolen](#a-private-key-was-stolen). If a Relay had the level `all` and the Hub key leaked, treat every secret of its user as leaked |
| Encryption key | See [The encryption key](#the-encryption-key) |
| WorkOS API key | Create a replacement in WorkOS, [update the Hub credentials](../../manual/configuration/workos.md#save-the-values), then delete the old key |
| OIDC client secret | Replace it at the provider and use the matching [integration command](../../manual/reference/hub-cli.md#setup-and-integrations) with the same issuer |
| Provider refresh token | End the affected login at the provider and stop the affected app or console access in the Hub |
| Cloudflare API token | New token in Cloudflare, `hub integrations set cloudflare`, delete the old token |
| Tunnel token (a thief could receive requests of your Hub) | Change the token of the tunnel in Cloudflare, then `hub addresses repair` |
| Loki password | Change it in Loki, then `hub integrations set loki` |
| MCP secret | Replace it at its service. Then change it where it was set: `.env`, or `hub mcps edit <mcp> --secret <NAME>`. The Relay uses the new value by itself |
| Export and its password | Treat every credential inside as leaked |

## Related decisions

- [Login providers, app tokens and console sessions](../requirements/2026-12-29-1640-backend-login-providers.md) (BE-93 to BE-99)
- [Hub and Relay, access, login and integrations](../requirements/2026-12-25-1804-backend.md) (BE-02, BE-09, BE-10, BE-11)
- [Identity with key pairs](../requirements/2026-12-25-1828-backend-relay-identity.md) (BE-26), [new key pairs](../requirements/2026-12-25-1828-backend-key-regeneration.md) (BE-27) and [the limit for key changes](../requirements/2026-12-26-2115-backend-hub-key-changes.md) (BE-73)
- [Login of users](../requirements/2026-12-26-1202-backend-user-login.md) (BE-65) and [its details](../requirements/2026-12-27-0005-backend-user-login-details.md) (BE-74 to BE-78)
- [CLI over a local socket](../requirements/2026-12-25-1947-backend-log-delivery-and-cli.md) (BE-43)
- [Manage the MCPs of a Relay from the Hub](../requirements/2026-12-27-1035-backend-mcp-management.md) (BE-79 to BE-85)
- [Details of backups](../requirements/2026-12-26-0500-infrastructure-backup-details.md)
