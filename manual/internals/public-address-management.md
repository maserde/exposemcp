# Public address management

The Hub compares what should exist with what it created, and closes the difference. This happens when you expose or hide an MCP, set up an integration, or run `hub addresses repair`. The change is saved first, so a failed step can run again.

## What should exist

| Resource | Details |
| --- | --- |
| Tunnel | Named `exposemcp-<uuid>`, with one rule that sends everything to `http://hub:8080` |
| DNS record | A proxied CNAME to `<tunnelId>.cfargotunnel.com`, with the comment "Created by ExposeMCP" |
| Redirect URI | `https://<hub>/auth/callback` only when WorkOS manages the login. No MCP address is registered at the provider |

The Hub finds the Cloudflare zone by the hostname. If several zones match, it uses the most specific one.

## Order of the steps

### 1. Tunnel

The Hub creates or checks the tunnel, and writes its token to the file `/tunnel/token`. If this step fails, the Hub stops here, because a DNS record without a tunnel would point to nothing.

### 2. Addresses that are needed

First the address of the Hub, then each exposed MCP.

### 3. Addresses that are not needed anymore

The Hub deletes them, but only those that it created.

Operations run one after another. Two changes at the same time therefore never create the same resource twice.

## Ownership

The table `external_resources` is the list of what the Hub created:

1. The Hub saves the **name** before it sends the request.
2. It saves the **ID** after the service answered.

If the Hub stops between both steps, the next run finds the resource by its name and does not create a second one.

A resource without an entry in this list belongs to somebody else. If it already does what the Hub needs, the status is `external`. If not, the status is `conflict`. The Hub changes neither of them.

## Update and repair

| Action | Creates missing parts | Restores what others changed |
| --- | --- | --- |
| Expose or hide an MCP | Yes, for this address | No |
| `hub addresses repair` | Yes, for all addresses | Yes |
| `hub addresses list` | No | No, it only reads |

## The tunnel container

The `cloudflared` service uses the same image as the Hub. It waits until the tunnel token file exists, and then opens the tunnel. The token is in its own volume, which this container can only read. It has no access to the data of the Hub.

## Without Cloudflare access

Without the Cloudflare integration, create the tunnel and DNS records yourself. Removing the integration does not delete them. Only the WorkOS callback can be managed separately. For other providers, register the Hub callback in the client settings.
