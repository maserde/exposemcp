# Configuration reference

ExposeMCP has few environment variables. You set most things with commands, and the Hub saves them in its database. No secret belongs into an environment variable of the Hub.

## Variables of the Hub

Set them in a `.env` file next to `compose.yml`, and then run `docker compose up -d --no-build`.

**`LOG_LEVEL`** (string, default `info`)

`error`, `warn`, `info` or `debug`.

**`AUDIT_DAYS`** (number, default `90`)

How many days the audit log is kept. With Loki, all log files are kept for 7 days.

**`AUDIT_INPUTS_DAYS`** (number, default `30`)

How many days recorded inputs are kept.

**`ACTIVITY_DAYS`** (number, default `30`)

How many days the activity list is kept.

These variables are for running the Hub without the delivered `compose.yml`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | The port of the Hub |
| `DATA_DIR` | `/data` | The data folder |
| `TUNNEL_DIR` | `/tunnel` | The folder for the tunnel token |

## Variables of the Relay

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATA_DIR` | `~/.exposemcp` | The data folder. Set it for every command of this Relay |
| `LOG_LEVEL` | `info` | The log level |

`npx @exposemcp/relay start` saves both for the service.

## compose.yml

| Setting | Value |
| --- | --- |
| Services | `hub` and `cloudflared`, both from the image `ghcr.io/maserde/exposemcp-hub` |
| Platforms | `linux/amd64` and `linux/arm64` |
| Volumes | `hub-data` at `/data`, and `tunnel` at `/tunnel` |
| Published ports | None |
| Security | Read-only file system, no capabilities, no new privileges, user without root rights |
| Restart | `unless-stopped` |
| Health check | `http://127.0.0.1:8080/health` inside the container |

`cloudflared` starts after the Hub is healthy. It can only read the volume `tunnel`.

## Settings that you change by command

| Setting | Command |
| --- | --- |
| Public address, owner and initial login provider | [`hub setup`](hub-cli.md#setup-and-integrations) |
| [Change provider or issuer](../configuration/login-providers.md#change-the-login-provider-or-its-address) | `hub login-provider change` with the Hub stopped |
| Current provider credentials, [Cloudflare](../configuration/cloudflare.md) or [Loki](../guides/activity-and-logs.md#send-the-logs-to-loki) | [`hub integrations set`](hub-cli.md#setup-and-integrations) |
| Hostname of an MCP | `hub mcps expose <mcp> --hostname <name>` |
| Recording of inputs | `hub mcps log-inputs <mcp> on` |
| Auto-approval | `hub clients auto-approve` |
| What the Hub may change on a Relay | `npx @exposemcp/relay management` |
