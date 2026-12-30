# ExposeMCP

ExposeMCP is a self-hosted gateway for developers who want an AI app to use private MCP tools without putting the MCP servers directly on the internet. The Hub handles login and access. The Relay runs on the machine that can reach your MCP servers.

This is an early **0.x** release. The setup and interfaces may change.

**Full documentation:** the [user manual](manual/README.md) has the [prerequisites](manual/prerequisites.md), [quickstart](manual/quickstart.md), [concepts and terms](manual/glossary.md), [how it works](manual/how-it-works.md), guides and technical reference.

```mermaid
flowchart LR
    A[AI app] --> C[Cloudflare]
    C --> H[Hub]
    H --> R[Relay]
    R --> M[MCP server]
```

## From zero to a tool call

You need Docker with Compose and at least 1 GB of free memory on the Hub host, Node.js 24 or later on the Relay host, a domain managed by Cloudflare and [one login provider](manual/configuration/login-providers.md). This example uses WorkOS AuthKit. You can also use Keycloak or your own OpenID Connect backend. The time server needs [uv](https://docs.astral.sh/uv/) on the Relay host. The Relay does not need Docker.

1. **Start the Hub.** In an empty folder on the Hub host, download only `compose.yml` from the release. No clone is needed. Run later Compose commands from this folder.

   ```sh
   curl -fL -o compose.yml https://github.com/maserde/exposemcp/releases/download/v0.7.0/compose.yml
   docker compose up -d --no-build
   ```

2. **Set up login and the tunnel.** Follow [Configure WorkOS](manual/configuration/workos.md) for the sign-in method and redirects. Replace the example URLs, email and client ID. Enter the WorkOS API key when asked. For another provider, use its setup command instead. Enter the [Cloudflare API token](manual/configuration/cloudflare.md) in the second command. The Hub creates the tunnel and DNS records.

   ```sh
   docker compose exec hub hub setup --url https://hub.example.com \
     --email owner@example.com --client-id client_example \
     --authkit-url https://auth.example.com
   docker compose exec hub hub integrations set cloudflare
   ```

   Open `https://hub.example.com/auth/login` and sign in as the owner.

3. **Pair the Relay.** Create a one-time token on the Hub host. Run the two `npx` commands on the Relay host. Read the pairing warning and enter the token when asked.

   ```sh
   docker compose exec hub hub relays create home
   npx @exposemcp/relay pair https://hub.example.com
   ```

4. **Add a tool server.** On the Relay host, save this as `~/.exposemcp/mcp.json`. This example uses a pinned time server and does not need API credentials.

   ```json
   {
     "mcpServers": {
       "time": {
         "command": "uvx",
         "args": ["--with", "mcp<2", "mcp-server-time==2025.8.4"]
       }
     }
   }
   ```

   ```sh
   npx @exposemcp/relay start
   ```

   On the Hub host, wait for `time` to show as online, then expose it. Copy the full URL that the command prints.

   ```sh
   docker compose exec hub hub mcps list
   docker compose exec hub hub mcps expose time
   ```

5. **Connect your AI app.** Add the URL as a remote MCP server in an app that supports Streamable HTTP and OAuth. Sign in as the owner. On the consent page, check the account, the redirect address and the tools. Then click **Allow**. The app works at once and gets all known tools of this MCP. The Hub issues the token for that MCP.

   ```sh
   docker compose exec hub hub clients list
   ```

   To limit an app later, replace `CLIENT_ID` with the ID from the list and `TOOL_NAME` with the name of a tool. To block it, use `hub clients revoke`.

   ```sh
   docker compose exec hub hub clients access CLIENT_ID --mcp time --tool TOOL_NAME
   ```

   To share an MCP with another person, see [Share MCPs with other people](#share-mcps-with-other-people).

   Ask the app to use the `time` MCP to report the current time in UTC.

Add `--help` to `docker compose exec hub hub` or `npx @exposemcp/relay` to see the commands. It also works for one group or one command, for example `hub clients --help` and `hub clients access --help`.

**Optional: shorter Hub commands.** In `docker compose exec hub hub`, the first `hub` is the container and the second is the command. To type only `hub`, add this alias to your shell profile, such as `~/.zshrc` or `~/.bashrc`, with the full path of your `compose.yml`. Then open a new terminal.

```sh
alias hub='docker compose -f /path/to/compose.yml exec hub hub'
```

Now `hub clients list` works from every folder. The alias needs a running Hub, so use the full `docker compose run` commands to restore a backup.

## Manage MCPs from the Hub

By default, only `mcp.json` on the Relay host defines the MCPs. A Relay can also let the Hub add, change and uninstall them. You choose this for each Relay, and only on the Relay host:

```sh
npx @exposemcp/relay management url
```

| Level | The Hub can manage | If somebody controls your Hub |
| --- | --- | --- |
| `off` (default) | Nothing | They can call the exposed MCPs, as before |
| `url` | MCPs with an address (Streamable HTTP or SSE) | They can also make the Relay connect to addresses in its network |
| `all` | Also MCPs that are started as a program | **They can run programs as your user, and read all your files and secrets on the Relay host** |

Choose `url` if you do not need to add programs from the Hub. The Hub can never change the level. Pairing again sets it to `off`.

Then use these commands on the Hub host. The help of each command says if it changes the Relay or the Hub.

```sh
docker compose exec hub hub mcps add grafana --relay home \
  --url http://127.0.0.1:3000/mcp --header 'Authorization: Bearer ${GRAFANA_TOKEN}'
docker compose exec hub hub mcps add time --relay home \
  --command uvx --arg --with --arg 'mcp<2' --arg mcp-server-time==2025.8.4
docker compose exec hub hub mcps config grafana
docker compose exec hub hub mcps edit grafana --secret GRAFANA_TOKEN
docker compose exec hub hub mcps uninstall grafana
```

- **Never write a secret into the command.** Use a name such as `${GRAFANA_TOKEN}` in single quotes. The command asks for the value and does not show it. It is encrypted for this Relay, so the Hub never saves or logs it. Other values, such as a plain `--env "LEVEL=debug"`, are visible to the Hub.
- **A new MCP is private** until you expose it. If you change its address or program, the Hub hides it until you expose it again.
- **`uninstall` and `remove` are different.** `uninstall` takes the MCP out of `mcp.json` on the Relay. Its record in the Hub stays. `remove` then makes the Hub forget the MCP and all access to it.
- Values that start with a dash need `=`, for example `--arg=-y`.
- A change writes `mcp.json` again as normal JSON, so your own formatting is lost.

## Share MCPs with other people

Use [custom roles](manual/guides/share-with-people.md#let-a-person-help-you-manage-the-hub) to let someone manage part of the Hub without giving them more MCP tools. List the actions with `hub roles actions`, create a role with `hub roles create activity-reader --action activity.read`, and assign it with `hub users role person@example.com --role activity-reader`. Delegates use the REST API; there are no console management pages yet.

Add the email of a person. Their apps work at once after the person clicks **Allow**, and every app of this person has the same access. Anyone else is refused after the login. Removing the person blocks all their apps.

Check the [invitation result](manual/guides/share-with-people.md#invite-a-person). If no email was sent and the command shows a login link, share it yourself. The person needs a verified and current email.

```sh
docker compose exec hub hub users allow person@example.com --mcp time
docker compose exec hub hub users show person@example.com
docker compose exec hub hub users invite person@example.com
docker compose exec hub hub users remove person@example.com
```

Choosing an MCP gives its current tools. Tools that appear later are not included, unless you add `--future-tools`. To give only some tools, add `--tool <name>` and separate several tools with commas, as in `--tool TOOL_ONE,TOOL_TWO`.

If several people or API keys need the same access, use an MCP tool group. A person has the access of all their groups, plus their direct access.

```sh
docker compose exec hub hub mcp-tool-groups create family
docker compose exec hub hub mcp-tool-groups allow family --mcp time
docker compose exec hub hub mcp-tool-groups assign family --user person@example.com
docker compose exec hub hub mcp-tool-groups show family
```

To give an app one address for the tools of a group, turn on its [MCP group link](manual/guides/connect-ai-apps.md#use-one-address-for-several-mcps). The command prints the address.

```sh
docker compose exec hub hub mcp-tool-groups link enable family
```

To see who called which tool and if it worked, use `hub activity list`. It can filter by user, client, key, MCP, result and time. The Hub keeps this list for 30 days. To change this, set `ACTIVITY_DAYS` in a `.env` file next to `compose.yml`.

```sh
docker compose exec hub hub activity list --user person@example.com --since 2026-12-01
```

## Back up and restore

The Hub backs up its database every day and keeps the last 7 copies. These copies are on the same disk and do not contain the encryption key. Make an export to protect against a lost disk, or to move the Hub to another machine. Export again after big changes, such as a new integration or Relay.

An export or restore briefly needs about 400 MB of memory. The `age` format uses this memory on purpose to make password guessing more expensive. At 256 MB, the process was killed in testing.

Run the Hub export on the Hub host and the Relay export on the Relay host. Follow the Hub command's printed `docker compose cp` instruction. Keep both encrypted files and their passwords somewhere off the hosts.

```sh
docker compose exec hub hub backup export
npx @exposemcp/relay backup export relay-backup.age
```

To restore the Hub, stop it first and replace `hub-backup.age` with the local export filename. Use `--replace` after the restore filename only if you intend to replace existing data. Restore can bring back access you later revoked, so review clients, users and keys after restart.

```sh
docker compose stop hub
docker compose run --rm -T hub sh -c 'umask 077; mkdir -p /data/backups && cat > /data/backups/restore.age' < hub-backup.age
docker compose run --rm hub hub backup restore /data/backups/restore.age
docker compose up -d --no-build
```

On the Relay host, run `npx @exposemcp/relay backup restore relay-backup.age`. Add `--replace` only to replace existing settings and keys. The Relay can stay running.

## Update

Before updating, [back up the Hub](manual/guides/backup-and-restore.md) and read the [update guide](manual/guides/update.md). Moving to Hub-issued tokens requires fresh logins. Apps of people who are not on the users list stop working, so add these people first.

Replace `compose.yml` with the asset from the release you want, using that release's version in the download URL above. Then update the Hub and the Relay on their respective hosts. The Hub image uses an exact version tag; only the npm update command uses `latest`.

```sh
docker compose pull
docker compose up -d --no-build
npx @exposemcp/relay@latest start
```

When a new version changes the database, the Hub first saves a copy as `before-update-<time>.sqlite` in `/data/backups`. If this copy fails, the update stops and the data stays unchanged. To go back to the old version after such an update, use the old `compose.yml` and restore this copy with `--replace`.

**Never run `docker compose down -v`.** The `-v` deletes the volume with all data, keys and automatic backups.

## Find a problem

Use the same request ID on the Hub and the Relay. Replace `REQUEST_ID` with the `requestId` from your logs. If the Relay is not connecting, check its status first.

```sh
npx @exposemcp/relay status
docker compose exec hub hub logs --request REQUEST_ID
npx @exposemcp/relay logs --request REQUEST_ID
```

## Security

- **No isolation.** The Relay starts command MCPs with your user rights. They can read or change anything you can, including files, keys, and other MCP secrets. Run only code you trust and pin package versions.
- **Management level `all` gives your Hub full control of the Relay host as your user.** Encrypted secrets do not prevent this. Use `off` or `url` if you can. See [Manage MCPs from the Hub](#manage-mcps-from-the-hub).
- **Terminal MCPs give anyone with access full control of your computer as your user.** Keep them hidden. If that user can manage Docker on the Hub host, a terminal MCP can also change the Hub.
- **Check before you click Allow.** A new app that you sign in to as the owner works at once and gets all known tools of the MCP. Check the redirect address and the tools on the consent page. Limit apps of terminal or database MCPs with `hub clients access`.
- **Allow only people you trust.** Apps of a listed user get access without review. Never allow a terminal MCP for another person. Make sure your login provider verifies email addresses.
- **Cloudflare can read the traffic.** Cloudflare terminates HTTPS on the public connection. The tunnel does not hide requests or tool results from Cloudflare.
- Report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/maserde/exposemcp/security/advisories/new), not a public issue.

## Development

From a source checkout with Node.js 24 or later:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build -w @exposemcp/relay
docker compose build
```

`make` shows short commands for these steps and for a development Hub and Relay.

[CONTRIBUTING.md](CONTRIBUTING.md) explains the folders and how to add a feature.

[MIT license](LICENSE)
