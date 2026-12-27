# Public addresses

Every exposed MCP has its own public hostname. The Hub creates what this address needs at Cloudflare and WorkOS, and removes it again when the MCP is hidden. You normally run one command: `hub mcps expose`.

## The address of an MCP

For a Hub at `https://hub.example.com`, the MCP `grafana` gets this address:

```text
https://mcp-grafana.example.com/mcp
```

You can choose another hostname:

```bash
hub mcps expose grafana --hostname graphs.example.com
```

> [!NOTE]
> The free certificate of Cloudflare covers one level below your domain. `mcp-grafana.example.com` works. `grafana.mcp.example.com` needs a paid certificate.

## Why each MCP has its own hostname

- A login token is valid for exactly one MCP address. A token for one MCP does not work at another one.
- AI apps handle every MCP as a separate server with its own login.
- The address of an MCP can never answer the API of the Hub.

## What the Hub creates

| Type | Where | Purpose |
| --- | --- | --- |
| `tunnel` | Cloudflare | One tunnel that brings all requests to the Hub |
| `dns_record` | Cloudflare | One record for the Hub and one for each exposed MCP |
| `oauth_resource` | WorkOS | Allows login tokens for the address of an MCP |
| `redirect_uri` | WorkOS | Allows the login of the Hub itself |

The Hub changes and deletes **only what it created**. If something else already uses a name, the Hub does not touch it and reports a conflict.

Without the Cloudflare integration, you manage the tunnel and the DNS records yourself.

## Check and repair

```bash
hub addresses list
hub addresses repair
```

`list` only reads. `repair` finishes failed steps, and restores what somebody changed or deleted outside of the Hub.

| Status | Meaning | What to do |
| --- | --- | --- |
| `ok` | The Hub created it, and it is right | Nothing |
| `external` | Somebody else created it, and it already does what the Hub needs | Nothing |
| `not_created` | A step is open or failed | Run `hub addresses repair` |
| `changed` | It was changed outside of the Hub | Run `hub addresses repair` |
| `missing` | It was deleted outside of the Hub | Run `hub addresses repair` |
| `conflict` | Something else uses this name | Remove the other record, or choose another hostname |
| `not_needed` | The Hub created it, but no longer needs it, for example after an MCP was hidden | Run `hub addresses repair` to delete it |
| `unknown` | The status could not be read | Check the error text in the list |

If a step fails while you expose an MCP, the Hub keeps your change and returns the error `public_address_incomplete`. Run `hub addresses repair` when the cause is solved.

The technical details are in [Public address management](../internals/public-address-management.md).
