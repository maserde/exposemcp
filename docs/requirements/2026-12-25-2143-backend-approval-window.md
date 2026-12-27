# Backend: approval window for new client apps

- **Date:** 2026-12-25 21:43 WIB
- **Scope:** Approval of client apps, MVP

## Decision

### BE-47. The owner can allow new apps for 10 minutes

**Status:** Superseded by BE-57. A switch without a time limit replaces the window.

**Still true:** Gemini does not show that an app waits for approval. It shows only "We had trouble connecting to this server" (checked on 2026-12-25). With Loki, an alert in Grafana for `client_needs_approval` can show such apps.

**Alternative rejected:** a notification by email or chat. The first try still fails, and it needs a new integration.
