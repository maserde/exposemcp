# Backend: login to the dashboard

- **Date:** 2026-12-26 11:58 WIB
- **Scope:** Who can log in to the console
- **Related:** BE-65

## Decisions

### BE-63. Only the owner logs in now, and the design allows a login for users later

**Status:** Superseded by BE-65. See [login and roles of users](2026-12-26-1202-backend-user-login.md).

### BE-64. What is prepared now for the login of users

**Status:** Superseded by BE-65. The prepared parts are now rules there: `role` in `GET /api/v1/session`, the saved WorkOS ID, and separate routes under `/api/v1/me`.
