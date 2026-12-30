# Connect and approve AI apps

An AI app connects to one MCP address at a time. The login provider checks the person. The Hub issues the token and decides which tools the app may use. This guide is for apps of the owner. For other people, see [Share with people](share-with-people.md).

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

### 3. Log in

Sign in with the owner account. On the Hub consent page, check the app name, redirect address and MCP. Cancel if any of them are unexpected. Consent lets the app receive a token. It does not replace approval.

### 4. Check the request

```bash
hub clients list
```

Check the user and the redirect addresses. The app chose its name itself, so the name proves nothing.

### 5. Approve it

```bash
hub clients approve CLIENT_ID
```

Without more options, the app gets all current tools of the MCP that it asked for.

If the app stopped waiting, connect it again. A different registration can need another approval.

## Choose the access

```bash
# Only one tool
hub clients approve CLIENT_ID --mcp grafana --tool search_dashboards

# Two MCPs with all their current tools
hub clients approve CLIENT_ID --mcp grafana --mcp time

# Also tools that appear later
hub clients approve CLIENT_ID --mcp grafana --future-tools
```

`--tool` works with exactly one `--mcp`. Use `hub clients access` to change the access later. It replaces the complete access of this app.

```bash
hub clients access CLIENT_ID --mcp grafana --mcp time
```

## Apps that ask again every time

Some apps, such as Gemini, register as a new client at each connection. Approve them with `--remember-app`:

```bash
hub clients approve CLIENT_ID --remember-app
```

The Hub then recognizes the app by its person and its redirect addresses. This works only if all redirect addresses are public HTTPS addresses.

## Apps that cannot wait

Some apps give up before you can approve them. Use auto-approval for a short time:

```bash
hub clients auto-approve on --mcp time
# Connect the app now.
hub clients auto-approve off
```

- It works only for apps that sign in with the **owner account**.
- Turn it on **before** you connect the app. An app that is already waiting must connect again.
- Turning it off does not take away access that was already given.
- The MCP must have been online once, so that the Hub knows its tools.

> [!WARNING]
> Without `--mcp`, auto-approval works for every exposed MCP. Always limit it, and turn it off at once.

## Block an app

```bash
hub clients revoke CLIENT_ID
hub clients remove CLIENT_ID
```

`revoke` blocks the app at once, also while its login is still valid. `remove` only makes the Hub forget the app, so it can ask for access again. To keep an app out, use `revoke`.
