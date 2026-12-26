# Backend: limit for changes of the Hub key

- **Date:** 2026-12-26 21:15 WIB
- **Scope:** What the Hub sends to a Relay after many planned key changes
- **Supersedes:** part of BE-27 in [2026-12-25-1828-backend-key-regeneration.md](2026-12-25-1828-backend-key-regeneration.md)
- **Superseded by:** none

How the keys work is explained in [Credentials and their usages](../concepts/2026-12-26-2114-credentials-and-usages.md).

## Decisions

### BE-73. The Hub sends only the newest 100 key changes

**Status:** Accepted

**Decision:** The Hub keeps every planned change of its key, but sends only the newest 100 to a Relay. The Hub and the Relay use the same limit in the shared code.

- A Relay that missed up to 100 changes follows them and connects by itself.
- A Relay that missed more must be paired again. Other Relays are not affected.

**Why:** A Relay accepts at most 100 changes, but the Hub sent all of them. After change 101, no Relay could connect, not even one that already knew the newest key.

**Alternative rejected:** Refuse change 101, as planned for D-BUG-04. The owner would then need a new Hub key and a new pairing of every Relay.

**Consequences:**
- Relays with version 0.2.0 need no update for this.
- The list in `hub-identity.json` keeps growing, but each entry is small.
- A stolen key still needs a new Hub key and new pairings (BE-27). `hub identity create` now says this if the old key still exists.
