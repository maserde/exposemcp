# Hub commands

The `hub` command runs inside the Hub container. Most commands talk to the running Hub. Stop the Hub for `encryption create`, `identity create`, `backup restore` and `login-provider change`. Start these commands with `docker compose run --rm hub hub <command>`.

```bash
docker compose exec hub hub <command>
```

## General rules

- `--help` or `-h` works at each level: `hub --help` shows the groups, `hub clients --help` the commands of one group, and `hub clients approve --help` the options of one command.
- `--json` prints the result as JSON.
- You can use the name or the ID of a resource.
- Options with `...` take several values. See [Several values](#several-values). Unknown or extra options are refused.
- A value cannot start with a dash. Only `--arg` accepts it, for example `--arg -y` or `--arg=-y`.
- Secrets are never options. The command asks for them and does not show them.
- An error ends with its code and request ID: `<detail> (<code>, requestId <id>)`.

### Several values

Separate several values of one option with commas: `--mcp grafana,datagrip`.

- You can also repeat the option, and mix both. `--mcp grafana,datagrip --mcp time` gives `grafana`, `datagrip` and `time`, in this order.
- Spaces around a value are removed.
- An empty value is an error that names the option. `a,,b`, `a,` and `,a` are all empty.
- A value that starts with a dash is refused, as for a single value.
- A rule that counts values counts each part. `--tool` with `--mcp a,b` is refused, as with two `--mcp`.
- Three options are the exception: `--arg`, `--env` and `--header`. A comma can be part of one value, so the commas stay in the value. Repeat these options for each value.
- A tool name can contain a comma. Then give the ID of the tool to `--tool`. Run `hub tools list <mcp> --json` to see the IDs.

## Output of lists

| Output goes to | Format |
| --- | --- |
| A terminal | A table with headers. If it is wider than the terminal, one block per item |
| A pipe or a file | One row per item, separated by tabs, without headers |

For scripts, `--json` is the safest choice.

## Setup and integrations

Use `hub setup --url <url> --email <email>` with one row of client options below. It defaults to WorkOS. Repeating setup invalidates console cookies and resets the owner account link.

For a different provider or issuer, [back up and stop the Hub first](../configuration/login-providers.md#change-the-login-provider-or-its-address). Use `hub login-provider change` with one complete row below, including `--provider`. Do not pass `--url` or `--email`. Enter the secret and then the exact Hub hostname when asked.

| Provider | Client options | Hidden input |
| --- | --- | --- |
| [WorkOS](../configuration/workos.md) | `--provider workos --client-id <id> --authkit-url <url>` | API key |
| [Keycloak](../configuration/keycloak.md) | `--provider keycloak --client-id <id> --issuer-url <url>` | Client secret |
| [Own backend](../configuration/own-oidc-backend.md) | `--provider oidc --client-id <id> --issuer-url <url> [--invitation-url <url>]` | Client secret |

| Command | What it does |
| --- | --- |
| `hub integrations list` | Shows the integrations |
| `hub integrations set workos --client-id <id> --authkit-url <url>` | Changes the WorkOS settings |
| `hub integrations set keycloak --client-id <id> --issuer-url <url>` | Updates credentials for the same realm issuer |
| `hub integrations set oidc --client-id <id> --issuer-url <url> [--invitation-url <url>]` | Updates credentials for the same issuer. Omit the invitation URL for link delivery |
| `hub integrations set cloudflare` | Saves the Cloudflare token and creates the tunnel and DNS records |
| `hub integrations set loki --url <url> [--username <name>] [--tenant <id>]` | Sends the logs to Loki |
| `hub integrations remove <name>` | Removes saved settings, not external resources. Removing credentials does not switch providers |
| `hub addresses list` | Checks Cloudflare resources and the WorkOS callback when applicable |
| `hub addresses repair` | Creates or restores what is missing or changed |

## Relays

| Command | What it does |
| --- | --- |
| `hub relays list` | Shows the Relays with their status and management level |
| `hub relays create <name>` | Creates a Relay and shows a pairing token |
| `hub relays pair <name>` | Shows a new pairing token for an existing Relay |
| `hub relays remove <name>` | Removes the Relay with its MCPs and all access to them |

## MCPs

| Command | What it does |
| --- | --- |
| `hub mcps list` | Shows all MCPs with their status and address |
| `hub mcps expose <mcp> [--hostname <name>]` | Makes an MCP public |
| `hub mcps hide <mcp>` | Makes it private again |
| `hub mcps log-inputs <mcp> on\|off` | Turns the recording of inputs on or off |
| `hub mcps config <mcp>` | Shows the configuration on the Relay |
| `hub mcps add <name> --relay <relay> ...` | Adds an MCP to a Relay |
| `hub mcps edit <mcp> ...` | Changes its configuration |
| `hub mcps uninstall <mcp>` | Deletes it from the Relay. The record in the Hub stays |
| `hub mcps remove <mcp>` | Forgets an MCP that its Relay no longer offers |

### Options of add and edit

| Option | For | Meaning |
| --- | --- | --- |
| `--url <url>` | Address | The address of the MCP |
| `--type http\|sse` | Address | The transport. The default is `http` |
| `--header "Name: value"` ... | Address | Sets a header |
| `--remove-header <name>` ... | Address | Only for `edit` |
| `--command <program>` | Program | The program |
| `--arg <value>` ... | Program | One argument. In `edit`, this replaces all arguments |
| `--env "NAME=value"` ... | Program | Sets a variable |
| `--remove-env <name>` ... | Program | Only for `edit` |
| `--secret <NAME>` ... | Both | Only for `edit`. Asks for a new value of this secret |

Options for an address and for a program cannot be mixed. These commands need a [management level](../guides/manage-from-hub.md).

## Tools

| Command | What it does |
| --- | --- |
| `hub tools list <mcp>` | Shows the tools of an MCP |
| `hub tools pending` | Shows new and changed tools |
| `hub tools review <mcp> [--tool <name>]...` | Marks tools as reviewed. This gives no access |

## Access options

Several commands use the same options:

| Option | Meaning |
| --- | --- |
| `--mcp <mcp>` ... | Gives access to this MCP, with its current tools |
| `--tool <name\|id>` ... | Only these tools. Needs exactly one `--mcp` |
| `--future-tools` | Also tools that appear later. Needs `--mcp` |
| `--mcp-tool-group <group>` ... | Gives an MCP tool group |

## API keys

| Command | What it does |
| --- | --- |
| `hub keys list` | Shows the API keys |
| `hub keys create <name> --days <n> [access options]` | Creates a key and shows it once |
| `hub keys access <name> --mcp <mcp>...` | Replaces the direct access. Groups stay |
| `hub keys revoke <name>` | Blocks the key forever |
| `hub keys remove <name>` | Deletes the key |

## Clients

| Command | What it does |
| --- | --- |
| `hub clients list` | Shows the apps |
| `hub clients approve <id> [--mcp <mcp>]... [--tool <name>]... [--future-tools] [--mcp-tool-group <group>]... [--remember-app]` | Unblocks an app. Without access options, it keeps the saved MCPs and groups. Without saved access, it gets the MCP that it asked for. With access options, they replace all saved access. `--remember-app` is accepted and has no effect |
| `hub clients access <name> [--mcp <mcp>]... [--tool <name>]... [--future-tools] [--mcp-tool-group <group>]...` | Replaces all access of the app, MCPs and groups. Give at least one `--mcp` or `--mcp-tool-group`. Every MCP and group that you leave out is removed |
| `hub clients revoke <name>` | Blocks the app |
| `hub clients remove <name>` | Forgets the app |
| `hub clients auto-approve` | Shows that apps of the owner connect without approval. This cannot be turned off, so `off` and `--mcp` give an error |

The access of an app of a listed user cannot be changed here, because it follows the user.

## Users

| Command | What it does |
| --- | --- |
| `hub users list` | Shows the people on the list and their roles |
| `hub users allow <email> [access options]` | Adds and invites a person, or updates their access |
| `hub users invite <email>` | Retries delivery or prints a login link for a listed person who has not connected an account |
| `hub users show <email>` | Shows the role, each tool and where the access comes from |
| `hub users role <email> --role <role>` | Assigns a custom role by name or ID |
| `hub users role <email> --none` | Removes the custom role from a user |
| `hub users remove <email>` | Removes the person and blocks all their apps |

## Roles

| Command | What it does |
| --- | --- |
| `hub roles list` | Shows each role's name, people count, chosen actions and ID |
| `hub roles actions` | Shows the available actions, what they do and what they include |
| `hub roles create <name> --action <action>...` | Creates a role with one or more actions |
| `hub roles change <role> [--name <name>] [--action <action>...]` | Renames a role or replaces all its actions, and shows what was added and removed |
| `hub roles remove <role>` | Deletes a role that is not assigned to anyone |

Separate several actions with commas, as in `--action activity.read,clients.read`. When changing a role, omitting `--action` keeps the saved actions. If someone changes the actions after the CLI reads them, the edit is refused; read the role and try again. Warnings for `mcps.configure` and `relays.manage` are printed to stderr with `--json`.

## MCP tool groups

The old `hub access-groups` command and `--access-group` option mean the same as `hub mcp-tool-groups` and `--mcp-tool-group`.

| Command | What it does |
| --- | --- |
| `hub mcp-tool-groups list` | Shows the groups, with the address of each enabled link |
| `hub mcp-tool-groups show <group>` | Shows the label, the link, the MCPs with their prefixes and tools, and the people, keys and apps of a group |
| `hub mcp-tool-groups create <name>` | Creates an empty group |
| `hub mcp-tool-groups allow <group> --mcp <mcp>...` | Adds access |
| `hub mcp-tool-groups disallow <group> --mcp <mcp>...` | Takes access away |
| `hub mcp-tool-groups assign <group> --user <email>\|--key <key>` | Gives the group to a person or key |
| `hub mcp-tool-groups unassign <group> --user <email>\|--key <key>` | Takes it away |
| `hub mcp-tool-groups remove <group>` | Deletes the group |

`allow` and `disallow` print to stderr how many users, API keys and clients the change affects. They do not ask and do not wait.

### MCP group link

An [MCP group link](../concepts/access-control.md#mcp-group-link) is one public address for the tools of one group. It is off by default.

| Command | What it does |
| --- | --- |
| `hub mcp-tool-groups link enable <group> [--slug <slug>] [--label <text>] [--prefix <mcp>=<prefix>]...` | Turns the link on, or changes its label and prefixes, and shows the address |
| `hub mcp-tool-groups link disable <group>` | Turns the link off at once. The group, all access and the saved address stay |

| Option | Meaning |
| --- | --- |
| `--slug <slug>` | The name in the address. The default is the group name. It can change only while the link is off. Turning the link on again gives the same address |
| `--label <text>` | A readable text for people. An empty text removes it. See the [limit](limits.md#access-and-credentials) |
| `--prefix <mcp>=<prefix>` ... | The prefix of one MCP in the tool names of the link. Separate several with commas, as in `--prefix grafana=gf,datagrip=db`. The MCP must be in the group. An empty prefix, as in `--prefix grafana=`, uses the MCP name again |

The command prints these warnings while the link is on. `show`, `allow` and `disallow` print the first two. The Hub never changes a name or an access because of a warning.

- The link leaves out hidden MCPs. The warning names the command `hub mcps expose <mcp>`.
- A tool name is longer than the [limit of 64 characters](limits.md#access-and-credentials). Use a shorter prefix.
- The group has more than one MCP. Only `link enable` prints this warning.

## Activity and logs

| Command | What it does |
| --- | --- |
| `hub activity list [filters]` | Shows tool calls |
| `hub logs --request <id>` | Shows all log lines of one request |

| Filter | Value |
| --- | --- |
| `--user <email>` | Calls of a person |
| `--client <name>` or `--key <name>` | Calls of an app or a key. Not both |
| `--mcp <mcp>` | One MCP |
| `--result <result>` | `success`, `failed`, `denied` or `cancelled` |
| `--since <time>`, `--until <time>` | `30m`, `2h`, `7d`, a UTC date or an ISO time |
| `--limit <n>` | 1 to 1000. The default is 50 |

## Keys and backups

| Command | What it does | Hub |
| --- | --- | --- |
| `hub identity rotate` | Replaces the key of the Hub, signed with the old one | Running |
| `hub identity create` | Creates a new key after a loss. Every Relay must be paired again | Stopped |
| `hub encryption create` | Creates a new encryption key after a loss, and deletes all saved settings and recorded inputs | Stopped |
| `hub backup export` | Writes an encrypted export | Running |
| `hub backup restore <file> [--replace]` | Restores an export or a copy of the database | Stopped |
