# Relay connection and pairing

The Relay opens one WebSocket to `wss://<hub>/api/v1/relay-connection` and keeps it open. All tool calls of its MCPs use this connection. Both sides first prove their identity with a signature.

## Pairing

Pairing exchanges the public keys once:

```mermaid
sequenceDiagram
    participant O as Owner
    participant H as Hub
    participant R as Relay
    O->>H: hub relays create home
    H-->>O: pair_... (saved only as a hash)
    O->>R: relay pair, with the token
    Note over R: Creates an Ed25519 key pair
    R->>H: POST /api/v1/pairings with token and public key
    Note over H: Checks the token and deletes it
    H-->>R: Relay ID and public key of the Hub
```

- The token has 32 random bytes, works for 15 minutes and only once.
- The Hub address must use HTTPS. Plain HTTP is allowed only for `localhost` and `127.0.0.1`.
- Private keys never leave their machine.
- Pairing an existing Relay again replaces its public key and sets its management level to `off`.

## Handshake

The Hub speaks first, and every connection uses new random values (nonces):

| Step | Message | Proves |
| --- | --- | --- |
| 1 | Hub sends `challenge` with a nonce | Nothing yet |
| 2 | Relay sends `authenticate` with its ID, its own nonce and a signature | The Relay has its private key |
| 3 | Hub sends `authenticated` with a signature over the nonce of the Relay | The Hub has its private key |

The signatures are JWTs with EdDSA (Ed25519). They are valid for 30 seconds, and clocks may differ by up to 5 minutes. Each signature names its purpose, so a signature for one purpose cannot be used for another. The handshake must finish within 10 seconds. The protocol version is 1.

## Messages

| Direction | Message | Purpose |
| --- | --- | --- |
| Relay to Hub | `mcps` | The complete list of MCPs and tools, the management level and the encryption key |
| Hub to Relay | `call` | Run a tool |
| Hub to Relay | `cancel` | Stop a call |
| Relay to Hub | `progress` | Progress of a running call |
| Relay to Hub | `result` | The result of a tool |
| Hub to Relay | `manage` | Read or change an MCP. See [Managed MCP changes](managed-mcp-changes.md) |
| Relay to Hub | `managed` | The answer to `manage` |
| Relay to Hub | `error` | A call or change failed, with a code |

Both sides check each message against a schema. An invalid message ends the connection.

## Keeping the connection open

| Setting | Value |
| --- | --- |
| Heartbeat | Every 25 seconds. Cloudflare closes a silent connection after 125 seconds |
| Wait before a new attempt | From 0.5 seconds, growing to 30 seconds, with a random part |
| Largest message | 16 MiB |

When the connection closes, all open calls end with `connection_lost`. Nothing is sent again.

## Close codes

| Code | Meaning |
| --- | --- |
| `4000` | A newer connection of the same Relay replaced this one |
| `4001` | The Relay was refused, for example because its key is not known |
| `4003` | The Relay was removed from the Hub |
| `4400` | A message did not follow the protocol |

## Changing a key

**Hub key:** `hub identity rotate` signs the new public key with the old private key. The Hub keeps these signed changes. A Relay with an older key gets the newest 100 changes at its next connection, and checks them one after another. A Relay that missed more must be paired again.

**Relay key:** `npx @exposemcp/relay identity rotate` sends the new public key, signed with the old key, to `PUT /api/v1/relays/{relayId}/public-key`.

A signature of this kind proves only that somebody had the old key. That is why a stolen key needs a [new pairing](../guides/rotate-and-recover.md#stolen-key-of-a-relay).
