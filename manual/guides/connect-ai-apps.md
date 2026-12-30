# Connect AI apps

An AI app connects to one address at a time: the address of one MCP, or a group link. The login provider checks the person. The Hub issues the token and decides which tools the app may use. This guide is for apps of the owner. For other people, see [Share with people](share-with-people.md).

## Requirements of the app

The app must support:

- Remote MCP servers over **Streamable HTTP**
- OAuth authorization code flow with PKCE, which ties the code to this login attempt
- The full MCP address as the requested resource. The app registers at the Hub or supplies a [client metadata document](../internals/login-and-oauth.md#login-of-an-ai-app)

An app without OAuth can use an [API key](api-keys.md) if it can send its own `Authorization` header.

## Connect an app

### 1. Copy the address

`hub mcps list` shows the address of each exposed MCP, such as `https://mcp-grafana.example.com/mcp`.

### 2. Add it to the app

Add the full address, with `/mcp`, as a remote MCP server. The app opens the login page.

### 3. Log in and allow

Sign in with the owner account. The consent page shows the account, the redirect address and the tools. The app chose its name itself, so the name proves nothing. Cancel if the redirect address or a tool is unexpected.

After **Allow**, the app works at once. It gets all known tools of the MCP that it asked for.

The MCP must have been online once, so that the Hub knows its tools. Otherwise the Hub refuses the request. Try again when the MCP is online.

### 4. Check the app

```bash
hub clients list
```

The list shows the app, its person and its redirect addresses.

## Choose the access

An app that already has access to this MCP keeps its limits when it connects again. If you removed an MCP from an app, only a new **Allow** gives it back. Limit the apps of terminal or database MCPs.

Use `hub clients access` to change the access. It replaces the complete access of this app: its MCPs and its MCP tool groups. Every MCP and group that you leave out is removed.

```bash
# Only one tool
hub clients access CLIENT_ID --mcp grafana --tool search_dashboards

# Two MCPs with all their current tools
hub clients access CLIENT_ID --mcp grafana,time

# Also tools that appear later
hub clients access CLIENT_ID --mcp grafana --future-tools

# An MCP tool group and one more MCP
hub clients access CLIENT_ID --mcp-tool-group monitoring --mcp time
```

`--tool` works with exactly one `--mcp`. Separate several values of one option with commas, as in `--mcp grafana,time`. The access of an app of a listed person follows the person, so you cannot change it here.

## Use one address for several MCPs

Use an [MCP group link](../concepts/access-control.md#mcp-group-link) when an app needs several MCPs. It is one address for the tools of one MCP tool group. Keep the group small.

```bash
hub mcp-tool-groups create monitoring
hub mcp-tool-groups allow monitoring --mcp grafana,datagrip
hub mcp-tool-groups link enable monitoring --label "Monitoring tools"
```

The last command prints the address, such as `https://mcp-monitoring.example.com/mcp`. The address uses the group name. To use another name, add `--slug <name>` the first time that you turn the link on.

Add the address to the app and log in, as in [Connect an app](#connect-an-app). The consent page shows the group and its tools. An app that is connected to the address of a single MCP must log in again here, because a login works [only at its own address](../concepts/public-addresses.md#why-each-mcp-has-its-own-hostname).

The tool names have the form `<prefix>_<tool name>`, for example `grafana_see-logs`. To choose shorter prefixes, separate them with commas:

```bash
hub mcp-tool-groups link enable monitoring --prefix grafana=gf,datagrip=db
```

To check the result, run `hub mcp-tool-groups show monitoring`. To stop the link, run `hub mcp-tool-groups link disable monitoring`. The group and the access stay.

## Apps that register again

Some apps, such as Gemini, register as a new client at each connection. The Hub recognizes such an app by itself. A new registration with the same person and exactly the same redirect addresses keeps the access, the limits and the block. This works only if all redirect addresses are public HTTPS addresses.

The option `--remember-app` is accepted and has no effect.

## Block an app

```bash
hub clients revoke CLIENT_ID
hub clients remove CLIENT_ID
```

`revoke` blocks the app at once, also while its login is still valid. `remove` only makes the Hub forget the app, so it can connect again after a new **Allow**. To keep an app out, use `revoke`.

To unblock an app, run `hub clients approve CLIENT_ID`. The app keeps its saved access.
