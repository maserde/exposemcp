# Activity, logs and Loki

The Hub records every tool call and every change. You can search the calls with one command, and follow a single request through both parts with its request ID. The result of a tool is never saved.

## Which record to use

| Record | Answers | Where | Kept |
| --- | --- | --- | --- |
| Activity | Who called which tool, and did it work? | Hub | 30 days, at most 500,000 calls |
| Audit log | The same, and who changed what? | Hub | 90 days |
| Recorded inputs | With which inputs was a tool called? | Hub, encrypted | 30 days. Off by default |
| Application log | What went wrong, and why? | Hub and Relay, each its own | 7 days |

With Loki, the Hub keeps all its log files for 7 days, because Loki has the older ones. The activity list does not change.

## List tool calls

```bash
hub activity list
hub activity list --user person@example.com --since 7d
hub activity list --mcp grafana --result failed --since 2026-12-01 --until 2026-12-08
```

- You can filter by `--user`, `--client`, `--key`, `--mcp` and `--result`.
- `--since` and `--until` accept a period such as `30m`, `2h` or `7d`, a date, or a full ISO time. All times are UTC. `--until` is not included.
- The list shows 50 calls. `--limit` allows up to 1000.

| Result | Meaning |
| --- | --- |
| `success` | The tool answered |
| `failed` | The tool reported an error, or the call did not reach it |
| `denied` | The client has no access to this tool |
| `cancelled` | The client stopped the call |

## Follow one request

Every request has a request ID. It is in the error message of a failed tool call, in the activity list with `--json`, and in each log line. Use the same ID on both sides:

```bash
hub logs --request REQUEST_ID
npx @exposemcp/relay logs --request REQUEST_ID
```

Run the second command on the machine of the Relay. The logs of a Relay never leave its machine.

## Record tool inputs

You can record the inputs of one MCP:

```bash
hub mcps log-inputs grafana on
hub mcps log-inputs grafana off
```

The Hub encrypts them on its disk and keeps at most 16 KiB for each call.

> [!WARNING]
> Inputs can contain private data and secrets that a person typed, for example in an SQL query. Hiding of secrets is not perfect. With Loki, the inputs are sent **readable**, so everyone who can read these logs can read them.

## Send the logs to Loki

```bash
hub integrations set loki --url https://loki.example.com --username hub --tenant home
```

The command asks for the password, and sends one test line before it saves the settings. The address must use HTTPS. `--username` and `--tenant` are optional.

The Hub sends its application log, its audit log and the recorded inputs. You can filter them by these labels:

| Label | Values |
| --- | --- |
| `service` | `hub` |
| `type` | `app`, `audit`, `audit-inputs` |
| `level` | `error`, `warn`, `info`, `debug` |
| `mcp` | Name of the MCP, only for tool calls |

```text
{service="hub", type="audit"} | json | result="denied"
```

If Loki is down, tool calls continue. The Hub remembers its position and sends the lines later. The log can contain a line twice, but it does not lose a line that is still on the disk. Loki can refuse lines that are too old. The Hub then skips them and reports this in its container output.

## Change how long records are kept

Create a `.env` file next to `compose.yml`:

`.env`:

```bash
ACTIVITY_DAYS=60
AUDIT_DAYS=180
AUDIT_INPUTS_DAYS=14
```

Then run `docker compose up -d --no-build`. The [configuration reference](../reference/configuration.md) lists all variables.
