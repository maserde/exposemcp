# MCPs and tools

An MCP is one MCP server that a Relay offers. It has a name and a list of tools. The Relay owns its configuration, and the Hub owns the decision who can use it.

## Kinds of MCPs

| Kind | How the Relay uses it |
| --- | --- |
| Program (`command`) | The Relay starts it and talks to it over its standard input and output |
| Address (`url`) with type `http` | The Relay connects with Streamable HTTP. This is the default |
| Address (`url`) with type `sse` | The Relay connects with the older SSE transport |

ExposeMCP passes on **tools**. Other MCP features, such as resources and prompts, are not offered to clients.

## The life of an MCP

```mermaid
stateDiagram-v2
    [*] --> Private: Relay reports it
    Private --> Exposed: hub mcps expose
    Exposed --> Private: hub mcps hide
    Private --> Uninstalled: hub mcps uninstall
    Exposed --> Uninstalled: hub mcps uninstall
    Uninstalled --> [*]: hub mcps remove
```

| Action | What changes |
| --- | --- |
| **Expose** | The MCP gets a public address. Only clients with access can use it |
| **Hide** | The address stops working. The Hub keeps the address and all access rules, but clients may have to log in again |
| **Uninstall** | The Relay deletes the MCP from `mcp.json`. The Hub hides it and keeps its record |
| **Remove** | The Hub forgets the MCP and all access to it. This works only when the Relay no longer offers it |

A new MCP is always private. If you change the address or the program of an exposed MCP from the Hub, the Hub hides it first. You then check it and expose it again.

> [!NOTE]
> If you delete an exposed MCP by hand in `mcp.json`, the Hub shows it as offline and does not hide it. Run `hub mcps hide` or `hub mcps remove` to take its public address away.

## Status

An MCP is `online` when its Relay is connected and the MCP answers. In every other case it is `offline`. The Hub keeps the known tools and all access rules of an offline MCP.

## New and changed tools

An update of an MCP can add a tool or change one. The Hub compares every report with the list that you reviewed:

| State | Meaning | Does it work? |
| --- | --- | --- |
| `reviewed` | You know this version of the tool | Yes, for clients with access |
| `new` | The tool appeared after the first report | Only for access that includes future tools |
| `changed` | The description or the inputs changed | Yes, as before |

The first tools of a new MCP count as reviewed, because nobody has access to them yet.

```bash
hub tools pending
hub tools review grafana
```

**A review gives no access.** It only says that you looked at the tool. To allow a new tool, change the access of the client, user, key or group.

> [!WARNING]
> A changed tool keeps working until you react. AI apps follow tool descriptions, so a harmful change can mislead them. Pin the versions of your MCP packages. An MCP at a remote address can change at any time.

## Recording inputs

The Hub does not save the inputs of tool calls. You can turn this on for one MCP:

```bash
hub mcps log-inputs grafana on
```

Read [Activity and logs](../guides/activity-and-logs.md) first, because inputs can contain private data.
