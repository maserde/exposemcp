# Backend: regenerating Hub and Relay key pairs

- **Date:** 2026-12-25 18:28 WIB
- **Scope:** What happens when a Hub or Relay key pair is lost, stolen or replaced, MVP
- **Supersedes:** none. Extends BE-26 in [2026-12-25-1828-backend-relay-identity.md](2026-12-25-1828-backend-relay-identity.md)
- **Superseded by:** [2026-12-26-2115-backend-hub-key-changes.md](2026-12-26-2115-backend-hub-key-changes.md) (part of BE-27)

## Context

BE-26 uses key pairs for identity. A lost key must not mean that the owner has to set up the platform again. A lost private key cannot be recovered, only replaced.

## Decisions

### BE-27. Hub and Relay key pairs can be regenerated

**Status:** Accepted, partly superseded by BE-73

**Decision:** The owner can create a new key pair for a Relay or the Hub at any time. Existing settings are kept.

**Details (Accepted 2026-12-25):**

| Case | What the owner does | What is kept |
|---|---|---|
| Relay key lost or stolen | Create a new one-time token for that **existing** Relay in the Hub, then run `relay pair` again | MCP configuration, approvals, exposure and access rules |
| Hub key lost or stolen | Create a new Hub key, then pair every Relay again | All Hub settings |
| Planned change, old key still safe | Run one command | Everything. The new key is signed with the old key, so no new pairing is needed |

> **Superseded by BE-73 (2026-12-26):** A Relay that missed more than 100 planned changes of the Hub key must be paired again.

- A new key never replaces the old one without a new pairing token or a signature from the old key. Otherwise, anyone could claim to be a Relay that lost its key.
- When a new key is active, the old key stops working at once and its open connection is closed.
- For a **stolen** key, always use a new pairing token. A thief could also sign a change with the old key.
- A missing key is never replaced silently. The Hub or Relay stops connecting and shows which command to run.
- Every key change is written to the audit log.

**Consequence:** Losing the Hub key affects every Relay, so it belongs in the backup.

**Not covered:** The encryption key for integration secrets (BE-11) is a different key. It can also be created again, but the saved secrets cannot be recovered and must be entered again.
