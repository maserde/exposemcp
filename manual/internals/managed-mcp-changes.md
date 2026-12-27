# Managed MCP changes

When you run `hub mcps add` or `edit`, the Hub only asks. The Relay checks the request against its own files and decides. The Hub never writes a file on the machine of the Relay.

## The way of a change

```mermaid
sequenceDiagram
    participant C as hub command
    participant H as Hub
    participant R as Relay
    C->>H: Read the MCP
    H->>R: manage: read
    R-->>H: Configuration and revision
    H-->>C: Configuration, revision, encryption key of the Relay
    Note over C: Encrypts the secrets for this Relay
    C->>H: Change with revision and encrypted secrets
    Note over H: Hides an exposed MCP if its target changes
    H->>R: Signed manage message
    Note over R: Checks level, signature, revision and rules
    Note over R: Writes mcp.json
    R-->>H: New configuration
```

## Checks on the Relay

The Relay reads its files again for each change and refuses it if one check fails:

| Check | Code |
| --- | --- |
| The management level allows this kind of change | `not_allowed` |
| The signature belongs to the paired Hub, this Relay and this connection | `not_allowed` |
| A new name is free | `name_taken` |
| The MCP exists | `not_found` |
| The file did not change since it was read | `changed` |
| The entry follows the rules | `invalid` |
| Every reference has a secret | `secret_missing` |
| The secrets can be decrypted | `secret_not_readable` |

At the level `url`, the Hub can neither touch a program entry nor turn an address into a program.

## Revisions

Each read returns a revision. It is a keyed fingerprint (HMAC-SHA256) of the complete `mcp.json`. A change must send the revision that it is based on. If the file changed in between, the Relay refuses, and no change is lost. The key of the fingerprint exists only in the memory of the Relay. So a revision is valid only until the Relay restarts.

## Encrypted secrets

1. Each Relay process creates a P-256 key pair in memory. It signs the public key with its Relay key, for the current connection.
2. The `hub` command encrypts each secret with this public key, as JWE with `ECDH-ES` and `A256GCM`.
3. The secret is bound to the Relay, the MCP, the address and the name. It cannot be moved to another MCP or address.
4. The Hub passes the encrypted text on. It does not save or log it.

> [!WARNING]
> This protects against a Hub that only reads. A Hub that is completely under the control of an attacker could give your command a false key, and at the level `all` it could simply run its own program.

## Where the Relay keeps the secrets

`hub-mcps.json` contains, for each MCP from the Hub, its secrets and the target for which they are valid. This has three effects:

- An MCP from the Hub cannot use a value from `.env` or from the environment of the Relay.
- When the address changes, the old secrets are not used for the new address.
- If the file is missing or damaged, MCPs with references do not start. Otherwise an MCP from the Hub would look like one that you wrote yourself.

This protection ends when you copy an entry to a new name, copy `mcp.json` alone to another machine, edit the entry by hand, or run an older version of the Relay.

## Writing the file

The Relay writes a temporary file and then renames it, so `mcp.json` is never half written. It keeps the file permissions and follows a symbolic link. If the write fails, it also restores `hub-mcps.json`.

## When no answer arrives

The Hub waits 15 seconds. If a write has no answer by then, the Hub does not know the result. It closes the connection and returns `relay_change_unknown`. Read the configuration before you repeat the change.
