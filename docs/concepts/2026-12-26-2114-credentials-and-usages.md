# Credentials and their usages

- **Scope:** Every key, token, password and cookie in ExposeMCP: what it is for, where it is, and what to do if it leaks
- **Kind:** Explanation, not a decision. If this text and a document in `docs/requirements/` differ, the decision is right

## In short

ExposeMCP has no single master password. Each credential proves one thing to one receiver:

```mermaid
flowchart LR
    App[AI app] -- "1. access token" --> Hub
    Script -- "2. API key" --> Hub
    Browser[Browser of the owner] -- "3. session cookie" --> Hub
    Hub <-- "4. Hub key and Relay key" --> Relay
    Relay -- "5. MCP secrets" --> MCP[MCP server]
    Hub -- "6. integration secrets" --> Ext[WorkOS, Cloudflare, Loki]
```

A credential works only on its own arrow. For example, an API key cannot open the console API, and the Hub key cannot call a tool as a client.

In this document, `hub …` means `docker compose exec hub hub …`, and `relay …` means `npx @exposemcp/relay …`.

## Four basic ideas

| Idea | How it works | Used for |
|---|---|---|
| **Key pair** | The private key signs, the public key only checks. The public key is not secret | Hub key, Relay key |
| **Bearer secret** | Whoever has the text can use it, so it must stay secret | API key, access token, pairing token, integration secrets |
| **Hash** | A fingerprint of a secret. It can check the secret, but not show it again | API key and pairing token in the database |
| **Encryption** | Makes data unreadable without a key, and readable again with it | Integration secrets, login cookies, tool inputs in the audit log, exports |

**A signature is not encryption.** The Hub key and the Relay key prove who is talking. They do not hide the messages. HTTPS protects the messages on the way, and Cloudflare can read them, because HTTPS ends there.

## All credentials

| Credential | Proves or protects | Where it is | How long it works |
|---|---|---|---|
| Hub key pair | "I am your Hub" | Hub: `hub-identity.json`. Each Relay has only the public key | Until it is changed |
| Relay key pair | "I am this Relay" | Relay: `relay.json`. The Hub has only the public key | Until it is changed or the Relay is removed |
| Pairing token (`pair_…`) | "The owner allows this Relay" | Shown once. The Hub has only its hash | 15 minutes, one use |
| Encryption key | Protects the saved secrets of the Hub | Hub: `encryption-key.json` | Until it is replaced |
| Session password | Protects the session cookie of the owner | Hub database, encrypted | Until the next `hub setup` |
| Session cookie | "I am the owner" in a browser | Browser of the owner | Until logout or the end of the WorkOS session |
| Login cookie | Connects the answer of WorkOS to this browser | Browser, encrypted | 10 minutes |
| Access token of an app | "This person uses this app for this MCP" | AI app. The Hub does not save it | Set by WorkOS |
| API key (`mcpk_…`) | "I am this script" | Script. The Hub has only its hash and last 4 characters | Until its end date, 1 to 3650 days |
| WorkOS API key | Lets the Hub use your WorkOS account | Hub database, encrypted | Set by WorkOS |
| Cloudflare API token | Lets the Hub manage its tunnel and DNS records | Hub database, encrypted | Set by Cloudflare |
| Tunnel token | Lets `cloudflared` open the tunnel | File in the `tunnel` volume | Until it is changed in Cloudflare |
| Loki password (optional) | Lets the Hub send logs | Hub database, encrypted | Set by Loki |
| MCP secrets | Let a Relay or MCP use services such as Grafana | Relay: `.env`, `mcp.json` or its environment. Secrets that were entered on the Hub: `hub-mcps.json` | Set by the service |
| Encryption key pair of a Relay | Lets only this Relay read an MCP secret that is entered on the Hub | Relay: only in memory. The Hub has only the public key while the Relay is connected | Until the Relay restarts |
| Backup password | Protects an export file | Only with you | As long as the export exists |

The Hub and the Relay create their key files so that only their own user can read them. You create `.env` and `mcp.json` yourself, so run `chmod 600` on both.

## Between Hub and Relay

### Hub key and Relay key

Each side has its own key pair (BE-26). A private key is never sent to the other side.

| Key | The private key signs | The public key is used by |
|---|---|---|
| Hub key | "I am the Hub" at every connection, and the next Hub key | Every Relay |
| Relay key | "I am this Relay" at every connection, and its own next key | The Hub |

### Scenario: pair a new Relay

The two sides do not know each other yet, so the owner connects them with a one-time token.

1. `hub relays create home` shows a pairing token. The Hub saves only its hash.
2. `relay pair https://hub.example.com` asks for the token. The Relay creates its key pair.
3. The Relay sends the token and its **public** key over HTTPS.
4. The Hub checks that the token is known, unused and not older than 15 minutes. It saves the public key of the Relay.
5. The Hub answers with its own **public** key, and the Relay saves it.

Now both sides know the public key of the other one. The token is used up and is not needed again.

### Scenario: a paired Relay connects

This happens at every start and after every lost connection. No secret is sent.

```mermaid
sequenceDiagram
    participant R as Relay
    participant H as Hub
    R->>H: Open the connection
    H->>R: Random value A
    R->>H: Random value B, and A and B signed with the Relay key
    Note over H: Checks with the saved public key of the Relay
    H->>R: A and B signed with the Hub key, and the newest key changes
    Note over R: Checks with the saved public key of the Hub
    Note over R,H: Both sides trust the connection
```

The random values are new each time, so a copied answer does not work later. Each signature is also valid for only a short time.

### Scenario: planned change of the Hub key

Use this only while the old private key is still secret. The old key signs the new key, like a trusted person who tells you their new address.

1. The Relay trusts **key 1**.
2. `hub identity rotate` creates **key 2**, and key 1 signs it. A later rotation creates **key 3**, and key 2 signs it.
3. The Hub keeps this list:

   | Change | New key | Signed by |
   |---|---|---|
   | 1 | key 2 | key 1 |
   | 2 | key 3 | key 2 |

4. When the Relay connects, it follows the list: key 1 proves key 2, and key 2 proves key 3.
5. The Hub must also sign the random values with key 3. Then the Relay saves key 3.

A Relay that was offline can follow several changes at once. A Relay that already knows key 3 skips the list.

**The limit is 100 changes (BE-73).** The Hub sends only the newest 100:

| The Relay missed | Result |
|---|---|
| 0 to 100 changes | It connects by itself |
| More than 100 changes | The first step of its chain is missing. Pair this Relay again. Other Relays are not affected |

### Scenario: planned change of a Relay key

`relay identity rotate` creates a new key pair for this Relay. The old key signs the new one, and the Hub replaces the public key at once. The Hub key does not change. No list is needed, because the Relay tells the Hub directly.

### Scenario: a private key was stolen

**Do not rotate a stolen key.** The thief has the old key too and can sign their own "new key" with it. Only a new pairing is safe, because it needs a token from you.

| Stolen key | What the thief can do | What they still need |
|---|---|---|
| Hub key | Act as your Hub, call the tools of your Relays, and change their MCPs as far as their management level allows | Control of the address of your Hub, because a Relay connects only there |
| Relay key | Act as this Relay: receive its tool calls and send false results | Nothing else |

**Steps for a stolen Relay key:**

1. Run `hub relays pair <name>` on the Hub.
2. Run `relay pair <hub address>` on the Relay host and enter the token. From this moment, the old key does not work any more. The settings and access rules stay.

The old key works until step 2. If you cannot do this now, `hub relays remove <name>` stops it at once, but also deletes the MCPs of this Relay and all access to them.

**Steps for a stolen Hub key:**

1. Create a new key while the Hub is stopped:

   ```sh
   docker compose stop hub
   docker compose run --rm hub mv /data/hub-identity.json /data/hub-identity.stolen.json
   docker compose run --rm hub hub identity create
   docker compose up -d --no-build
   ```

2. For **every** Relay, run `hub relays pair <name>` and then `relay pair <hub address>`. A Relay trusts the stolen key until it is paired again.
3. When everything works, delete `hub-identity.stolen.json`. Make a new export and delete the old ones, because they contain the stolen key.

If somebody could read `hub-identity.json`, they could probably read `encryption-key.json` in the same folder. Then follow the steps for the encryption key too.

## From a client to the Hub

### Scenario: a person connects an AI app

1. The app calls an MCP address without a token. The Hub answers where to log in.
2. The person logs in through WorkOS AuthKit. The app gets an **access token**, and can get a refresh token to renew it.
3. The app sends the access token with every request.
4. The Hub checks the signature with the public keys of AuthKit, the end time, and that the token is for exactly this MCP address.
5. The Hub looks up what this person and this app may use. A valid token alone gives no access.

The Hub never sees the password of the person and does not save the token. `hub clients revoke <name>` blocks one app, and `hub users remove <email>` blocks all apps of a person. Both work at once, also while the token is still valid.

### Scenario: a person disconnects an app

A person on the users list can disconnect their own app. There is no page for this yet, only the API.

1. The Hub deletes the authorization of the app at WorkOS, so the app cannot renew its login.
2. The Hub saves the time, and refuses every access token from before it.

The person can connect the app again with a new login. This is different from `hub clients revoke`: an app that the owner blocked stays blocked.

### Scenario: a script uses an API key

A script cannot log in with a browser, so it gets its own key.

1. `hub keys create report --days 90 --mcp grafana` shows the key once.
2. The script sends it as `Authorization: Bearer mcpk_…`.
3. The Hub calculates its hash and finds the key, its end date and its allowed tools.

**If it leaks:** run `hub keys revoke report` and create a new key. A revoked key can never become active again.

## The owner

### Scenario: the owner logs in with a browser

1. The Hub sends the browser to the login page of WorkOS AuthKit, and asks for a new sign-in every time. A short-lived **login cookie** makes sure that the answer belongs to this browser.
2. The first login connects the account with the verified owner email. After that, only this account ID is accepted.
3. The browser gets the **session cookie**. It is encrypted with the session password, and it is sent only to the Hub, never to the address of an MCP.
4. Important changes need a login from the last 10 minutes: integration secrets, users, access groups, auto-approval, and the configuration of MCPs on a Relay.

**If the session cookie leaks:** run `hub setup` again with the same values. It creates a new session password, so every old cookie stops working. Then log in again, because the setup also forgets which account is the owner.

### Scenario: a user logs in with a browser

A person on the users list uses the same login page and gets the same kind of session cookie. The Hub gives them the role `user`, so they reach only their own data.

The Hub checks the list at every request. After `hub users remove <email>`, the session stops at the next request. It also does not work again when the person is added later, because the sign-in must be newer than the entry in the list.

**If the session cookie of a user leaks:** end the session of the person in the WorkOS dashboard. The cookie stops working when its access token ends, normally after some minutes. To stop it at once, run `hub users remove <email>` and add the person again. This also blocks all their apps, and you must approve each one again with `hub clients approve`.

### Scenario: the owner uses the CLI

The `hub` command needs no password. It uses the data folder and a local socket file in it. **Whoever can run commands in the Hub container controls the Hub** (BE-43). So protect the account that manages Docker on that machine.

## Secrets that the Hub uses for other services

| Secret | Used for | If it leaks |
|---|---|---|
| WorkOS API key | Read users and apps, log in the owner, register MCP addresses | Create a new key in WorkOS, run `hub integrations set workos` with it, delete the old key |
| Cloudflare API token | Create the tunnel and DNS records | Create a new token in Cloudflare, run `hub integrations set cloudflare` with it, delete the old token |
| Tunnel token | Connect `cloudflared` with Cloudflare. A thief could receive requests of your Hub | Change the token of the tunnel in Cloudflare, then run `hub addresses repair` |
| Loki password | Send logs | Change it in Loki, then run `hub integrations set loki` |

The Hub tests a new secret before it saves it, and later shows only its last 4 characters.

### The encryption key

The encryption key is **not** the Hub key:

| | Encryption key | Hub key |
|---|---|---|
| Job | Hide data in the database and in the audit log | Prove who the Hub is |
| Used by | Only the Hub | Hub and Relays |
| If it is lost | Saved secrets cannot be read. Enter them again | Every Relay must be paired again |

It is outside the database, so a copied database or a daily backup does not show the integration secrets.

**If it is stolen together with the database:** the thief can read all integration secrets. Replace each secret at its service first. Then create a new encryption key. This also deletes the settings of the Hub and the saved tool inputs of the audit log, so set the Hub up again:

```sh
docker compose stop hub
docker compose run --rm hub rm /data/encryption-key.json
docker compose run --rm hub hub encryption create
docker compose up -d --no-build
docker compose exec hub hub setup --url … --email … --client-id … --authkit-url …
docker compose exec hub hub integrations set cloudflare
```

Then log in as the owner, and set up Loki again if you use it. Relays, users, clients and API keys stay. Old exports contain the old key, so delete them.

## MCP secrets on the Relay

An MCP often needs its own secret, for example a Grafana token. It is stored only on the Relay (BE-02). There are two ways to set it.

### Scenario: a secret is set on the machine of the Relay

1. Write `GRAFANA_TOKEN=…` in `~/.exposemcp/.env`.
2. Use `${GRAFANA_TOKEN}` in `mcp.json`, in `env` or `args` of a command, or in `url` or `headers` of an address.
3. The Relay puts the value in when it starts or calls the MCP.

An MCP that runs as a command gets only the values written in its own entry. **This is not isolation:** it runs as your user, so it can still read the `.env` file. Run only MCPs that you trust.

### Scenario: a secret is entered on the Hub

This works only if the owner allowed it on the machine of the Relay with `relay management url` or `relay management all` (BE-79).

```mermaid
sequenceDiagram
    participant C as hub command
    participant H as Hub
    participant R as Relay
    R->>H: Public encryption key, signed with the Relay key
    Note over H: Checks the signature with the saved public key of the Relay
    C->>H: Asks for the public key
    Note over C: Encrypts the secret for this Relay, MCP, address and name
    C->>H: Encrypted secret
    H->>R: The change with the encrypted secret, signed with the Hub key
    Note over R: Checks the level, signature and entry, then decrypts and saves it
```

1. `hub mcps add grafana … --header 'Authorization: Bearer ${GRAFANA_TOKEN}'` asks for `GRAFANA_TOKEN` and does not show it.
2. The command encrypts it. The Hub only passes it on, and never saves or logs it.
3. The Relay saves it in `hub-mcps.json`, which only its own user can read. `mcp.json` contains only the name.

**The two ways do not mix:** an MCP from the Hub cannot use a value from `.env`, and its secret works only for this MCP and address. With a new address, the secret must be entered again.

The Relay knows from `hub-mcps.json` which MCPs came from the Hub. If this file is missing or damaged, MCPs with a name such as `${TOKEN}` do not start. If you delete an MCP from the Hub in `mcp.json`, its secrets are deleted, but the Relay still remembers where it came from.

These actions on the machine remove this protection, so check the address of the MCP first:
- copying an MCP from the Hub to a new name, or `mcp.json` alone to another machine
- changing an MCP from the Hub by hand
- going back to a Relay version that does not know `hub-mcps.json`

**What the encryption does not prevent:** a compromised Hub can give the command a false key and read secrets that are entered after that. At the level `all`, it can also run a program that reads all secrets of the user.

### If an MCP secret leaks

Replace it at its service first. Then change it where it was set: in `.env`, or with `hub mcps edit <mcp> --secret <NAME>`. The Relay uses the new value by itself.

## Backups

| File | Contains | Protected by |
|---|---|---|
| Daily database copy of the Hub | Database with hashes and encrypted secrets, but no key files | File rights |
| `hub backup export` | Database, encryption key and Hub key | Backup password |
| `relay backup export` | `mcp.json`, `.env`, `hub-mcps.json` and `relay.json` | Backup password |

The backup password has at least 12 characters and is not saved anywhere. Without it, an export cannot be opened. **With an export and its password, somebody has everything**, so keep them in different places.

A restore also brings old access back. A key that you revoked after the backup is active again, so check clients, users and keys after a restore.

## Logs

- Known secret fields are masked in application and audit logs, and secrets of an MCP are masked in its error messages.
- Tool inputs are saved only if you turn it on with `hub mcps log-inputs <mcp> on`. They are encrypted on the Hub, but sent **decrypted** to Loki if you use it. They can contain secrets that a person typed.

## Which steps for which leak

| What leaked | First step |
|---|---|
| API key | `hub keys revoke <name>` |
| Token of an app, or a lost device | `hub clients revoke <name>` |
| Account of a person | `hub users remove <email>` |
| Session cookie of the owner | `hub setup` again |
| Session cookie of a user | End the session in the WorkOS dashboard |
| Unused pairing token | Wait until its 15 minutes are over, then pair the Relay with a new token. This also removes a key that a thief may have added |
| Relay key | `hub relays pair <name>`, then pair again |
| Hub key | New Hub key, then pair every Relay again. If a Relay had the level `all`, treat every secret of its user as leaked |
| Encryption key | Replace all integration secrets, then create a new key |
| WorkOS, Cloudflare, Loki or MCP secret | Replace it at its service, then in the Hub or Relay |
| Export and its password | Treat every credential inside as leaked |

## Related decisions

- [Hub and Relay, access, login and integrations](../requirements/2026-12-25-1804-backend.md) (BE-02, BE-09, BE-10, BE-11)
- [Identity with key pairs](../requirements/2026-12-25-1828-backend-relay-identity.md) (BE-26), [new key pairs](../requirements/2026-12-25-1828-backend-key-regeneration.md) (BE-27) and [the limit for key changes](../requirements/2026-12-26-2115-backend-hub-key-changes.md) (BE-73)
- [Login of users](../requirements/2026-12-26-1202-backend-user-login.md) (BE-65) and [its details](../requirements/2026-12-27-0005-backend-user-login-details.md) (BE-74 to BE-78)
- [CLI over a local socket](../requirements/2026-12-25-1947-backend-log-delivery-and-cli.md) (BE-43)
- [Manage the MCPs of a Relay from the Hub](../requirements/2026-12-27-1035-backend-mcp-management.md) (BE-79 to BE-85)
- [Details of backups](../requirements/2026-12-26-0500-infrastructure-backup-details.md)
