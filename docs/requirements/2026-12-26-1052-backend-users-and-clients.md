# Backend: users and clients

- **Date:** 2026-12-26 10:52 WIB
- **Scope:** Names in the code, API, CLI, logs and docs
- **Related:** ENG-04

## Decision

### BE-61. The words are "user" and "client" everywhere

**Status:** Accepted

**Decision:** A **user** is a person. A **client** is the app that this person connects, such as Claude. The code, API and CLI use the same two words.

| Place | User | Client |
|---|---|---|
| CLI | `hub users` | `hub clients` |
| API | `/api/v1/users` | `/api/v1/clients` |
| Code | `User`, `UserRepository` | `findClient`, `createPendingClient` |
| Log events and error codes | `user_...` | `client_...` |

**Rules:**
- `/api/v1/oauth-grants` is the old address of the clients, released in version 0.1.1. It still works, because v1 must not break (BE-30).
- `oauth_grant` stays as the saved type of a credential, next to `api_key`.
- `clientId` is the ID that OAuth gives to one registration. One client can have several (BE-46), so it is not the ID of the client in the Hub (`crd_...`).
- `userId` is the ID of a person at the login provider (BE-94). It is not the ID of an entry in `users`.
- `rememberApp` and `--remember-app` keep their released names.
- Texts may say "app" or "client app" to explain what a client is.

**Why:** "client" is the released name and the word of the OAuth and MCP protocols.

**Alternatives rejected:**
- "App" instead of "client": it changes released commands, log events and error codes.
- `allowed-users` instead of `users`: exact, but longer.
