# Backend: regenerating Hub and Relay key pairs

- **Date:** 2026-12-25 18:28 WIB
- **Scope:** What happens when a Hub or Relay key pair is lost, stolen or replaced, MVP
- **Related:** BE-26, BE-73, [credentials and their usages](../concepts/2026-12-26-2114-credentials-and-usages.md)

## Decisions

### BE-27. Hub and Relay key pairs can be regenerated

**Status:** Accepted

**Decision:** The owner can create a new key pair for a Relay or the Hub at any time. Existing settings are kept. A lost private key cannot be recovered, only replaced.

| Case | What the owner does | What is kept |
|---|---|---|
| Relay key lost or stolen | Create a new one-time token for that **existing** Relay in the Hub, then run `relay pair` again | MCP configuration, exposure and access rules |
| Hub key lost or stolen | Create a new Hub key, then pair every Relay again | All Hub settings |
| Planned change, old key still safe | Run one command | Everything. The new key is signed with the old key, so no new pairing is needed |

**Rules:**
- A Relay that missed more than 100 planned changes of the Hub key must be paired again (BE-73).
- A new key never replaces the old one without a new pairing token or a signature from the old key. Otherwise, anyone could claim to be a Relay that lost its key.
- When a new key is active, the old key stops working at once and its open connection is closed.
- For a **stolen** key, always use a new pairing token. A thief could also sign a change with the old key.
- A missing key is never replaced silently. The Hub or Relay stops connecting and shows which command to run.
- Every key change is written to the audit log.

**Consequence:** Losing the Hub key affects every Relay, so it belongs in the backup.

**Not covered:** The encryption key for integration secrets is a different key (BE-11).
