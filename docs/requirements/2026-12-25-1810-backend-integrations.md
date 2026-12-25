# Backend: WorkOS and Cloudflare managed through their APIs

- **Date:** 2026-12-25 18:10 WIB
- **Scope:** How the Hub manages Cloudflare Tunnel, DNS and WorkOS, MVP
- **Supersedes:** part of BE-15 in [2026-12-25-1804-backend.md](2026-12-25-1804-backend.md)
- **Superseded by:** none

## Context

Requirement R2 asks for one place to manage the integrations. Today, tunnel hostnames, DNS and WorkOS Resource Indicators are edited by hand in two external dashboards.

## Decisions

### BE-18. The Hub manages WorkOS and Cloudflare through their APIs

**Status:** Accepted

**Decision:** Daily management of tunnels, DNS and WorkOS happens in the Hub, through the dashboard or CLI. The external dashboards are needed only for settings that have no documented API.

**What the APIs cover (vendor docs checked 2026-12-25, not tested with a real account):**

| Task | Through API |
|---|---|
| Create a tunnel, read its status, change its hostnames | Yes, Cloudflare |
| Create DNS records | Yes, Cloudflare |
| Create, list and delete Resource Indicators | Yes, WorkOS |
| Create, change and delete login redirect addresses | Yes, WorkOS |
| List and delete MCP client apps, remove a user's authorization | Yes, WorkOS |
| Enable Google login and enter Google credentials | No API found, WorkOS dashboard |
| Enable client registration (CIMD, DCR) | No API found, WorkOS dashboard |

**Details (Accepted 2026-12-25):**
- The Hub shows a checklist with links for the manual WorkOS steps, and checks the result where it can.
- Exposing an MCP runs the needed API calls in order. If one fails, the Hub shows which step failed and can retry it safely.
- The Hub changes or deletes only the resources it created, and records their IDs.
- The Hub compares its state with Cloudflare and WorkOS, and shows differences instead of overwriting them silently.
- `cloudflared` runs in the Compose stack and reads the tunnel token from a file, not from a command argument.

**Risks:**
- **High:** the Cloudflare tunnel permission is for the whole account, so the token can also change tunnels that the platform does not own. The Hub must only use its own tunnel ID.
- **Medium:** the free Cloudflare certificate covers `example.com` and one level below it. `grafana.example.com` works, but `grafana.mcp.example.com` needs a paid certificate option or a custom certificate.
- **Medium:** default Google credentials in WorkOS work only in the staging environment. Production needs its own Google OAuth client.

## References

- [Cloudflare: create a tunnel by API](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel-api/)
- [Cloudflare: tunnel run parameters](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/)
- [Cloudflare: Universal SSL limits](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/)
- [WorkOS: OAuth resource API](https://workos.com/docs/reference/authkit/oauth-resource.md)
- [WorkOS: redirect URI API](https://workos.com/docs/reference/authkit/redirect-uri.md)
- [WorkOS: Connect applications API](https://workos.com/docs/reference/workos-connect/applications.md)
- [WorkOS: Google OAuth](https://workos.com/docs/integrations/google-oauth.md)
- [WorkOS: AuthKit for MCP](https://workos.com/docs/authkit/mcp.md)
