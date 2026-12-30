# Data, encryption and backups

ExposeMCP keeps its data in plain files and in SQLite. Secrets that the Hub must be able to use again are encrypted. Secrets that it only has to check are saved as hashes.

## Files of the Hub

All files are in the volume `hub-data`, at `/data`:

| File | Content |
| --- | --- |
| `hub.sqlite` | The database |
| `activity.sqlite` | The list of tool calls |
| `hub-identity.json` | The key pair of the Hub |
| `encryption-key.json` | The encryption key |
| `backups/` | Copies of the database and exports |
| `logs/` | Daily log files |
| `loki-checkpoint.json` | How far the logs were sent to Loki |
| `hub.sock` | The local socket for the `hub` command |

The tunnel token is in the volume `tunnel`, at `/tunnel/token`. The files of the Relay are listed on the [Relay page](../concepts/relay.md#files-of-the-relay).

## What is encrypted

| Data | Method |
| --- | --- |
| Provider credentials, Cloudflare token, Loki password and session password | AES-256-GCM (JWE, `dir`) with the encryption key |
| Recorded tool inputs | The same |
| OAuth signing material, provider refresh tokens, OAuth and console session payloads, login attempt cookies | Encrypted with the Hub encryption key |
| Console session ID | Signed in the browser cookie. The database stores a SHA-256 hash of the ID |
| Exports | age format with your password |
| API keys and pairing tokens | Not encrypted, but saved as a SHA-256 hash |

Names, emails, rules and hostnames in the database are readable.

After you save an integration secret, the Hub shows at most its last 4 characters. Short secrets stay fully hidden.

## Creation of keys

The Hub creates its keys at the first start. It creates a new encryption key **only when nothing was saved with an old one**. If a key file is lost later, the Hub stops with an explanation and does not replace the key silently.

## Tests of integration settings

The Hub tests new settings before it saves them:

| Integration | Test |
| --- | --- |
| WorkOS | Reads the AuthKit metadata, compares the issuer, and lists one user |
| Keycloak and own OIDC backend | Check discovery and client credentials with an invalid code. Keycloak also checks Standard flow and the callback without a browser login |
| Cloudflare | Finds the zone, and checks the tunnel and DNS permissions |
| Loki | Writes one test line |

## Automatic copies

| Copy | When | Kept |
| --- | --- | --- |
| `daily-<date>.sqlite` | Once a day | Newest 7 |
| `before-update-<time>.sqlite` | Before a change of the database structure | Newest 7 |
| `before-restore-<time>/` | Before a restore with `--replace` | Until you delete it |

## Export format

An export is one file in the [age](https://age-encryption.org/) format, protected by a password. Inside is a JSON document with the kind (`hub` or `relay`), a version, the time and the files.

## How a restore stays safe

### 1. Check that nothing runs

The Hub refuses a restore while it is running.

### 2. Unpack into a separate folder

The active files are not touched yet.

### 3. Check the content

The Hub checks the keys, the integrity of the database, its version history, and that the key can open the encrypted settings.

### 4. Replace

The Hub clears console sessions in the restored database. Existing files move to `before-restore-<time>`, and the restored ones take their place. Review restored access before use.
