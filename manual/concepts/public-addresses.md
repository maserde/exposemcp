# Public addresses

Every exposed MCP has its own public hostname. With Cloudflare configured, the Hub creates its DNS record and removes the record it owns when you hide the MCP. No login provider needs the MCP address.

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

- A login token is valid for exactly one address: the address of one MCP, or the address of an [MCP group link](access-control.md#mcp-group-link). A token for one address does not work at another one.
- AI apps handle every MCP as a separate server with its own login.
- The address of an MCP can never answer the API of the Hub.

## What the Hub creates

| Type | Where | Purpose |
| --- | --- | --- |
| `tunnel` | Cloudflare | One tunnel that brings all requests to the Hub |
| `dns_record` | Cloudflare | One record for the Hub, one for each exposed MCP and one for each enabled MCP group link |
| `redirect_uri` | WorkOS only | Allows the Hub callback. For Keycloak or your own backend, configure it yourself |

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
