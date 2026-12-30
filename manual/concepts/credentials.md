# Credentials and what they do

ExposeMCP has no master password. Each credential proves one thing to one receiver. For example, an API key cannot open the API of the console, and the key of the Hub cannot call a tool as a client.

```mermaid
flowchart LR
    App[AI app] -- "access token" --> Hub
    Script -- "API key" --> Hub
    Browser -- "session cookie" --> Hub
    Hub <-- "Hub key and Relay key" --> Relay
    Relay -- "MCP secrets" --> MCP
    Hub -- "integration secrets" --> Ext[Login provider, Cloudflare, Loki]
```

## Four basic ideas

| Idea | How it works | Used for |
| --- | --- | --- |
| **Key pair** | The private key signs, the public key only checks | Hub key, Relay key |
| **Bearer secret** | Whoever has the text can use it | API key, access token, pairing token |
| **Hash** | A fingerprint that can check a secret, but not show it again | Saved API keys and pairing tokens |
| **Encryption** | Makes data unreadable without a key | Integration secrets, login attempts, saved sessions, logged inputs, exports |

**A signature is not encryption.** The keys of the Hub and the Relay prove who is talking. HTTPS protects the messages on their way, and Cloudflare can read them, because HTTPS ends there.

## All credentials

### Clients and people

| Credential | Proves | Where it is | How long it works |
| --- | --- | --- | --- |
| Hub access token | This app can present a grant for one address (an MCP or a group link) | AI app | 10 minutes at most, only while the grant is live |
| Hub refresh token | The app can ask for another access token | AI app | Rotates on renewal. See [limits](../reference/limits.md#login) |
| Provider refresh token | The Hub can check the person's login | Encrypted in the Hub database, never given to the app | Until the provider refuses it or the Hub ends the login |
| API key (`mcpk_...`) | I am this script | In the script. The Hub has its hash and last 4 characters | Until its end date, 1 to 3650 days |
| Session cookie | The browser holds a signed ID for a console session | Browser. The Hub stores a hash of the ID | Only while the [session](../internals/login-and-oauth.md#login-to-the-hub) is valid |
| Login cookie | The provider's answer belongs to this browser | In the browser, encrypted | 10 minutes |

### Hub and Relay

| Credential | Proves or protects | Where it is | How long it works |
| --- | --- | --- | --- |
| Hub key pair | I am your Hub | `hub-identity.json`. Each Relay has only the public key | Until you change it |
| Relay key pair | I am this Relay | `relay.json`. The Hub has only the public key | Until you change it or remove the Relay |
| Pairing token (`pair_...`) | The owner allows this Relay | Shown once. The Hub has its hash | 15 minutes, one use |
| Encryption key pair of a Relay | Only this Relay can read a secret that you enter on the Hub | In the memory of the Relay | Until the Relay restarts |

### Saved secrets

| Credential | Used for | Where it is |
| --- | --- | --- |
| Encryption key | Protects the saved secrets of the Hub | `encryption-key.json`, outside the database |
| Session password | Signs console session IDs | Hub database, encrypted |
| OAuth signing key | Signs app tokens, not Relay messages | Hub database, encrypted |
| WorkOS API key or OIDC client secret | Connects the Hub to its login provider | Hub database, encrypted |
| Cloudflare API token | Manage the tunnel and DNS records | Hub database, encrypted |
| Tunnel token | Open the tunnel | File in the tunnel volume |
| Loki password | Send logs. Optional | Hub database, encrypted |
| MCP secrets | Let an MCP use a service such as Grafana | On the Relay, never saved on the Hub |
| Backup password | Opens an export | Only with you |

## The two key files of the Hub

They are easy to confuse:

|  | Encryption key | Hub key |
| --- | --- | --- |
| Job | Hides data in the database and in the audit log | Proves who the Hub is |
| Used by | Only the Hub | The Hub and its Relays |
| If you lose it | Enter the integration secrets again | Pair every Relay again |

The encryption key is outside the database. A daily backup contains only the database, so it does not show your integration secrets.

## If something leaks

The page [Rotate keys and recover](../guides/rotate-and-recover.md) has the steps for each credential.

> [!WARNING]
> Do not rotate a key pair that was stolen. The thief also has the old key and can sign their own new key with it. Pair again instead.
