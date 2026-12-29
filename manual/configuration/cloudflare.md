# Configure Cloudflare

Cloudflare makes the Hub reachable from the internet, without an open port. With an API token, the Hub creates the tunnel and the DNS records itself.

## Before you start

- A domain that Cloudflare manages.
- The Hub address must be a **subdomain**, such as `hub.example.com`, not `example.com`. The default address of an MCP replaces the first part: `mcp-<name>.example.com`.
- Run `hub setup` for your [login provider](login-providers.md) first. The Hub finds the Cloudflare zone from its own address.

## Create the API token

Create the token at <https://dash.cloudflare.com/profile/api-tokens>, only for your domain:

| Scope | Permission | Level |
| --- | --- | --- |
| Account | Cloudflare One Connector: cloudflared (older name: Cloudflare Tunnel) | Edit |
| Zone | DNS | Edit |
| Zone | Zone | Read |

You do not need to enter an account ID or a zone ID. The Hub reads them from Cloudflare.

## Save the token

```bash
docker compose exec hub hub integrations set cloudflare
```

The command asks for the token. The Hub saves it encrypted.

Before it saves, the Hub checks that the token can find your domain, and can read tunnels and DNS records. **The check only reads.** A token with "Read" instead of "Edit" passes it, and then the creation fails.

## What the Hub creates

| Resource | Details |
| --- | --- |
| Tunnel | `exposemcp-<uuid>`. It sends all requests to `http://hub:8080` |
| DNS records | A proxied CNAME for the Hub and for each exposed MCP, with the comment "Created by ExposeMCP" |

The Hub writes the tunnel token into the `tunnel` volume. The `cloudflared` service of `compose.yml` waits for this file and then connects, so you do not copy any token. Do not rename the `hub` service.

Check the result:

```bash
docker compose exec hub hub addresses list
```

## Change or remove the token

Run `hub integrations set cloudflare` again to replace the token. `hub integrations remove cloudflare` deletes only the saved token. The tunnel and the DNS records stay.

## Without the Cloudflare integration

You must then bring the requests to the Hub yourself:

- Run your own tunnel or reverse proxy that reaches `http://hub:8080` and keeps the original hostname. The Hub chooses the MCP by this name.
- Create one DNS record for the Hub and one for each exposed MCP.

The included `cloudflared` service keeps waiting and does nothing.

## Problems

| Message | Solution |
| --- | --- |
| `The Hub has no public address yet` | Run `hub setup` first |
| `The API token cannot see the domain of ...` | Add "Zone, Zone, Read" for this domain |
| `The API token needs the permission "..."` | Add the permission to the token |
| `public_address_incomplete` | The message names the step that failed. Fix it, then run `hub addresses repair` |
| Status `conflict` | Another DNS record uses the name. Remove it, or expose the MCP with another `--hostname` |
