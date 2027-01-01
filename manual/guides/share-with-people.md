# Share MCPs with other people

You share MCPs with a person by adding their email to the list of users. Their apps then work at once after the person clicks **Allow**, and all their apps have the same access. A person who is not on the list is refused after the login.

## Before you start

- Check [how your login provider handles invitations](../configuration/login-providers.md). If you use WorkOS, check both [redirect settings](../configuration/workos.md#settings-in-the-workos-dashboard).
- If the provider does not send invitations, arrange an account there for the person.

> [!WARNING]
> Add only people you trust, and never share a terminal MCP. With such an MCP, a person controls your computer as your user.

## Invite a person

```bash
hub users allow person@example.com --mcp time
```

The Hub saves the person first. Check the result:

- `sent`: the login provider accepted the invitation request.
- `link_only`: no email was sent. Share the displayed login link. It contains no secret and does not give access by itself.
- `failed`: the person stays on the list. Fix the reported problem.

To retry or get the link again before the person connects their account, run:

```bash
hub users invite person@example.com
```

The person needs a verified and current email. Send them the MCP address too. They add it to their AI app and check the Hub consent page.

## Choose the tools

| Command option | The person gets |
| --- | --- |
| `--mcp grafana` | All tools that the MCP has now |
| `--mcp grafana --tool search_dashboards` | Only this tool |
| `--mcp grafana --future-tools` | All tools, also those that appear later |

Running `users allow` again for the same person updates the access. **`--mcp` replaces all direct access** and keeps the groups. So name every MCP that the person should have.

## Use MCP tool groups

If several people need the same access, use a group:

```bash
hub mcp-tool-groups create family
hub mcp-tool-groups allow family --mcp time
hub mcp-tool-groups assign family --user person@example.com
```

A person can have several groups. They get the sum of all groups and their direct access. You can also add a new person directly with a group:

```bash
hub users allow other@example.com --mcp-tool-group family
```

| Task | Command |
| --- | --- |
| Take an MCP out of a group | `hub mcp-tool-groups disallow family --mcp time` |
| Take the group away from a person | `hub mcp-tool-groups unassign family --user person@example.com` |
| See who has the group | `hub mcp-tool-groups show family` |
| Delete the group | `hub mcp-tool-groups remove family` |

A change of a group counts for all its people and keys from the next request.

A group can also have an [MCP group link](../concepts/access-control.md#mcp-group-link): one address for the tools of the group. To turn it on, see [Use one address for several MCPs](connect-ai-apps.md#use-one-address-for-several-mcps).

## See what a person can use

```bash
hub users show person@example.com
hub activity list --user person@example.com
```

The first command shows each tool and where its access comes from. The second one shows the calls.

## If the person already had an app

This person may already have an app with its own limits. When you add the person to the list, the access of the person **replaces** the access of this app. The command warns you if the app loses something.

## Block one app or remove the person

```bash
hub clients revoke CLIENT_ID
hub users remove person@example.com
```

`users remove` blocks **all** apps of the person at once. If you add the person again later, unblock each old app with `hub clients approve`.

## What a user can do alone

A user can log in to the Hub and use the API for their own data: their profile, their MCPs and their apps. They can disconnect one of their own apps. The app then needs a new login. There is no web page for this yet.

## Let a person help you manage the Hub

First add the person to the users list. A role lets them manage part of the Hub; it does not give them more MCP tools.

```bash
hub roles actions
hub roles create activity-reader --action activity.read
hub users role person@example.com --role activity-reader
```

They sign in at `https://hub.example.com/auth/login` and use the [REST API](../reference/rest-api.md). The console shows them the pages that the role allows, but cannot change anything yet. Remove their role with `hub users role person@example.com --none`. Review what they granted to others separately; removing their role does not undo those grants.
