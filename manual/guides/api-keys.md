# Use API keys for scripts

A script cannot log in with a browser, so it uses an API key. A key has an end date and its own access to MCPs and tools. It works only at the addresses of MCPs, never for the API of the Hub.

## Create a key

```bash
hub keys create report --days 90 --mcp grafana --tool search_dashboards
```

- `--days` is required. A key can be valid for 1 to 3650 days.
- Give access with `--mcp`, with `--mcp-tool-group`, or with both.
- **The key is shown only once.** Save it in the secret store of your script. The Hub keeps only its hash and its last 4 characters.

## Call an MCP

Send the key in the `Authorization` header to the address of the MCP. This example uses the official TypeScript SDK:

`call-tool.ts`:

```ts
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const client = new Client({ name: 'report', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL('https://mcp-grafana.example.com/mcp'), {
  requestInit: { headers: { Authorization: `Bearer ${process.env.MCP_API_KEY}` } },
});

await client.connect(transport);
console.log(await client.listTools());
await client.close();
```

The list contains only the tools that this key may use.

## Change the access

```bash
hub keys access report --mcp grafana --mcp time
hub mcp-tool-groups assign reports --key report
```

`keys access` replaces the direct access and keeps the groups. The name and the key itself stay the same.

## Revoke a key

```bash
hub keys revoke report
```

The key stops working at once. **A revoked key can never become active again.** Create a new one instead. `hub keys remove report` also deletes it from the list.

An expired, revoked or unknown key gets the answer `401`. A valid key without access to the MCP gets `403` with the code `access_denied`.

## See what a key did

```bash
hub activity list --key report --since 7d
```
