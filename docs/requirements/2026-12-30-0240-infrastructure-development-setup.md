# Infrastructure: development setup with real apps and login providers

- **Date:** 2026-12-30 02:40 WIB
- **Scope:** Development and manual tests of login and OAuth with real AI apps
- **Related:** [BE-93 to BE-99](2026-12-29-1640-backend-login-providers.md), [INF-06](2026-12-26-0430-infrastructure-public-project.md), [BE-14](2026-12-25-1804-backend.md)

## Decision

### INF-12. Our code runs from the source, and third-party services run in Docker

**Status:** Accepted

**Decision:** `make setup`, `make dev`, `make provider` and `make clean` run one script, `scripts/dev/`. A programmer can test everything alone with a real AI app.
- **From the source:** the Hub, the Relay and a dummy MCP server, which the Relay offers as two MCPs.
- **In Docker:** Keycloak, `cloudflared` and PostgreSQL, in the project `exposemcp-dev`. WorkOS and Cloudflare are online services.
- `make setup` also creates the Cloudflare tunnels and the DNS records.
- Login providers: Keycloak, and a WorkOS test environment. One command changes between them.
- In the container of the Hub tunnel, the name `hub` is the computer of the programmer. So the tunnel target `http://hub:8080` works without a change in the Hub, and the Hub must use port 8080.
- PostgreSQL is only for the database tests, because the Hub uses SQLite (BE-14). `make test-postgres` and `make test-linux` use the same service, also without `.env`. Its data is only in memory.
- Settings and secrets come from `.env` in the repository root. Git ignores it. `.env.example` lists them.
- The user names and passwords of Keycloak, PostgreSQL and the test users are in `.env` too. `make setup` saves a random password in each empty line, and refuses passwords with fewer than 16 characters.
- The data is in `data/hub` and `data/relay`, the same folders as for `make dev-hub` and `make hub`. `make setup` refuses folders that already have other data. A real Hub or Relay on the same machine does not change.
- `make clean` deletes only what the setup created: tunnels and DNS records that point to them, WorkOS users and redirect address by saved ID, containers, and the data of the development Hub and Relay. It asks for the domain first.
- Only WorkOS keys that start with `sk_test_` are accepted, because the clean-up deletes users.

By hand, because WorkOS has no API for it: the environment, its API key and the sign-in methods.

**Why:** a code change needs only a restart, not a new image, and a normal debugger works. The first test with real apps needed many manual steps in three dashboards, and nobody could repeat it without help.

**Alternatives rejected:**
- **The Hub in Docker too:** every code change needs a new image.
- **Keycloak without Docker:** it needs Java and a separate download on every computer.
- **`cloudflared tunnel login` for the tunnels:** it cannot delete DNS records, and it saves a certificate that can manage more than the test needs. The Hub's own Cloudflare client does both with one limited token.
- **Free temporary addresses (`trycloudflare.com`):** two of two addresses never got a DNS record in the first test. They also change at each start.

**Risks:**
- **Medium:** these tests do not cover the Hub image. Test it separately before a release.
- **Medium:** `.env` and `data/` hold secrets as plain text. Use a token only for the test domain, and run `make clean` after the tests.
- **Low:** the login and admin pages of Keycloak are public while `make dev` runs. All passwords are long and random.

**Not included:** a permanent staging environment. It should use the released image and the normal `compose.yml`.
