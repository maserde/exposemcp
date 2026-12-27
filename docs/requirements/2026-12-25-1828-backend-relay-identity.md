# Backend: Relay and Hub identity

- **Date:** 2026-12-25 18:28 WIB
- **Scope:** How a Relay and the Hub prove who they are on each connection, MVP
- **Related:** BE-04, BE-25, BE-27, ENG-03

## Decisions

### BE-26. Relays and the Hub prove their identity with key pairs

**Status:** Accepted

**Decision:** The Hub and each Relay have their own Ed25519 key pair. During pairing (BE-04), they exchange public keys. On every connection, each side signs a random value from the other side, and refuses the connection if the signature does not match the saved public key.

**Rules:**
- Private keys never leave the machine where they were created.
- The Hub stores only the public key of a Relay.
- The signed data includes both random values, the Relay ID and the purpose, so a signature cannot be used again or for something else.
- The one-time pairing token works once and expires quickly.
- Unpairing a Relay in the Hub closes its open connection at once, and its key stops working.
- Signatures are short-lived signed tokens (JWT with EdDSA) through `jose`, not our own message format or direct calls to the crypto module (ENG-03).

**Why:** The Hub's address is public. A fake Relay could return false results, and a fake Hub could send tool calls to a Relay. With key pairs, no secret is sent when connecting, and a leaked Hub database does not allow anyone to act as a Relay.

**Alternatives rejected:**
- Long-lived secret token: it is sent on every connection, so a leak allows a copy of the Relay.
- Client certificates (mTLS): Cloudflare ends TLS, so the Hub would depend on Cloudflare to check them.

**Risks:**
- **Medium:** someone with full access to a Relay machine can copy its private key. The owner must unpair that Relay.
- **Medium:** the check covers the start of the connection. After that, messages are protected only by TLS, which ends at Cloudflare. Management changes are signed one by one (BE-82).
- **Low:** if the Hub's key is lost, every Relay must be paired again. Include it in the backup.
