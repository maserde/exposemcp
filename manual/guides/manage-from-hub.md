# Manage MCPs from the Hub

By default, only the files on the machine of the Relay define the MCPs. You can allow the Hub to change them, so you do not need a login on that machine for every change. You decide this for each Relay, and only on its own machine.

## Allow the management

Run this on the machine of the Relay:

```bash
npx @exposemcp/relay management url
```

| Level | The Hub can manage |
| --- | --- |
| `off` | Nothing. This is the default |
| `url` | MCPs with an address |
| `all` | Also MCPs that start as a program |

> [!CAUTION]
> At the level `all`, whoever controls your Hub can run programs as your user, and read all your files and secrets on this machine. Choose `url` if you do not need to add programs from the Hub.

`npx @exposemcp/relay management` without a level shows the current one. Pairing again sets it to `off`.

## Add an MCP

**With an address:**

```bash
hub mcps add grafana --relay home \
  --url http://127.0.0.1:3000/mcp \
  --header 'Authorization: Bearer ${GRAFANA_TOKEN}'
```

**As a program:**

```bash
hub mcps add time --relay home \
  --command uvx --arg --with --arg 'mcp<2' --arg mcp-server-time==2025.8.4
```

The new MCP is private. Expose it when you are ready.

- Repeat `--arg`, `--header` and `--env` for each value.
- Values that start with a dash need `=`, for example `--arg=-y`.

## Enter a secret

**Never write a secret into the command.** Use a reference in single quotes, such as `'Authorization: Bearer ${GRAFANA_TOKEN}'`. The command then asks for the value and does not show it.

The command encrypts the value for this one Relay. The Hub only passes it on, and never saves or logs it. The headers `Authorization`, `Proxy-Authorization`, `Cookie` and `X-API-Key` always need a reference.

> [!WARNING]
> Values without a reference, such as `--env "LEVEL=debug"`, are visible to the Hub.

To replace a secret later:

```bash
hub mcps edit grafana --secret GRAFANA_TOKEN
```

The Relay keeps these secrets in `hub-mcps.json`. They work only for this MCP and this address. An MCP from the Hub cannot use a value from `.env`.

## Look at a configuration

```bash
hub mcps config grafana
```

For an MCP that was written on the Relay, the Hub shows only the kind and the names of headers or variables. The values stay hidden.

## Change an MCP

```bash
hub mcps edit grafana --url http://127.0.0.1:3001/mcp
hub mcps edit time --arg --with --arg 'mcp<2' --arg mcp-server-time==2025.8.4 --env 'TZ=UTC'
```

| Change | What happens to an exposed MCP |
| --- | --- |
| Address, type, program, arguments or variables | The Hub hides it. Check it and expose it again |
| Only headers or secrets | It stays exposed |
| An MCP that was written on the Relay | The Hub hides it, because it cannot compare the hidden values |

`--arg` replaces all arguments. When you edit an MCP that was written on the Relay, give the complete new address or program. The old headers, arguments and variables are replaced.

After a new address, you must enter the secrets again.

## Uninstall and remove

These are two different steps:

```bash
hub mcps uninstall grafana
hub mcps remove grafana
```

1. `uninstall` deletes the MCP from `mcp.json` on the Relay. The Hub hides it and keeps its record.
2. `remove` makes the Hub forget the MCP and all access to it.

## Good to know

- Every change writes `mcp.json` again as normal JSON. Your own formatting is lost.
- If somebody changed the file at the same time, the Hub refuses your change with `resource_changed`. Read the configuration again and repeat it.
- If the Relay does not answer in time, you see `relay_change_unknown`. The change may have worked. Check it with `hub mcps config`.

The page [Managed MCP changes](../internals/managed-mcp-changes.md) explains the signatures and the encryption behind these commands.
