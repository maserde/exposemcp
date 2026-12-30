# Troubleshooting

Start with the request ID. It is in the message of a failed tool call and in every error of the Hub. Use it on both sides:

```bash
hub logs --request REQUEST_ID
npx @exposemcp/relay logs --request REQUEST_ID
```

## Quick checks

| Command | Shows |
| --- | --- |
| `hub relays list` | Is the Relay online and paired? |
| `hub mcps list` | Is the MCP online and exposed? |
| `hub addresses list` | Are the tunnel, DNS records and any managed WorkOS callback right? |
| `hub clients list` | Which apps are known, and which are blocked? |
| `npx @exposemcp/relay status` | Does the Relay run, and with which Hub? |
| `docker compose logs hub` | Why does the Hub not start? |

## The Relay is offline

1. Run `npx @exposemcp/relay status` on its machine. If it is stopped, run `npx @exposemcp/relay start`.
2. Check that the machine can reach the Hub: open `https://hub.example.com/health` in a browser.
3. If the Relay was removed or its key does not match, pair it again with `hub relays pair <name>`.

On macOS, the service starts at login, not at boot. On Linux, you can also read the journal: `journalctl --user -u exposemcp-relay`.

## An MCP stays offline

- **The first start is slow.** `npx` or `uvx` may download a package. The Relay waits up to 5 minutes.
- **A program is not found.** The service gets the `PATH` from the terminal in which you ran `start`. After you installed a new program, run `npx @exposemcp/relay start` again.
- **A variable is missing.** Add it to `~/.exposemcp/.env`, or to the `env` of the entry. A program gets no other variables of your shell.
- **An error in `mcp.json`.** The Relay keeps the running MCPs and writes the reason to its log.
- **`hub-mcps.json` is missing.** MCPs with a reference such as `${TOKEN}` do not start. The log says how to repair it.

The log of the Relay contains the last output lines of a program that failed. The files are in `~/.exposemcp/logs`.

## An app cannot connect

| What you see | Cause | Solution |
| --- | --- | --- |
| `404` at the address | The MCP is hidden, or the hostname is wrong | `hub mcps expose <mcp>`, and check `/mcp` at the end |
| The page says that the owner must add your email | The person is not on the users list | `hub users allow <email> --mcp <mcp>`, then connect again |
| `access_denied` | The app is blocked, has no access to this MCP, or the person is not on the users list | Check `hub clients list`, or `hub users show <email>` |
| The Hub refuses the connection and asks you to try again | The MCP has no known tools | Start the MCP, wait until `hub mcps list` shows it online, then connect again |
| `invalid_target` | The requested MCP address is missing, wrong or hidden | Copy the full exposed URL, including `/mcp` |
| `invalid_grant` on renewal | The app cannot use this refresh token | Check the account, then sign in again |
| `temporarily_unavailable` | Registration is limited or renewal cannot reach the provider | Check [limits](../reference/limits.md#login) and retry later |
| The app asks for a login again and again | Its token is not valid for this address | Remove the server in the app and add it again |
| The app is logged in, but has no tools, for example after an update | The app does not use its new login. `hub activity list` then shows no calls from it. Seen with ClickUp | Remove all connections to the Hub in the app, then add them again |
| The app does not show a new tool | New tools are blocked | See [New and changed tools](../concepts/mcps-and-tools.md#new-and-changed-tools) |

## A login fails

The browser shows one general message, so that nobody can find out who is on the list. The log has the reason:

| Reason in the log | Meaning |
| --- | --- |
| `unverified_email` | The login provider did not confirm the email |
| `unlisted_email` | The person is not on the list |
| `linked_to_another_account` | This entry already belongs to another account |
| `link_lost` | The connection with the account changed during the login |
| `stale_authentication` | The sign-in is older than the entry in the list. Log in again |

If the start page shows "not found", [check the session](../quickstart.md#4-log-in-as-the-owner) before you change any settings.

For `503 integration_unavailable`, check the provider and retry. Do not reset the Hub for an outage. For a failed setup, check the [provider settings](../configuration/login-providers.md), including the exact issuer and callback. Repeating `hub setup` invalidates console cookies and resets the owner account link. It does not switch providers.

## An address does not work

Run `hub addresses list`, solve the cause, and run `hub addresses repair`. Common causes:

- The Cloudflare token has too few permissions. The message names the missing one.
- Another DNS record already uses the name. The status is `conflict`.
- The hostname is two levels below the domain. The free certificate of Cloudflare covers one level.

## A change was refused

| Code | Meaning |
| --- | --- |
| `relay_management_not_allowed` | The management level of the Relay does not allow this change |
| `resource_changed` | Somebody changed it at the same time. Read it again and repeat |
| `relay_change_unknown` | The Relay did not answer in time. Check the result before you repeat |
| `mcp_in_use` | The Relay still offers this MCP. Uninstall it first |

The page [Error codes](../reference/errors.md) lists all of them.

## The Hub does not start

`docker compose logs hub` shows the reason. The Hub stops on purpose when a key file is missing, and tells you the command to repair it. See [Lost key files](rotate-and-recover.md#lost-key-files).
