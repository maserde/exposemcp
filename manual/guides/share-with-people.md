# Share MCPs with other people

You share MCPs with a person by adding their email to the list of users. Their apps then get access without waiting for your approval, and all their apps have the same access.

## Before you start

- Set both redirect addresses in WorkOS, as described in the [quickstart](../quickstart.md). Without them, the invitation link does not lead to your Hub.
- Turn off sign-up in WorkOS. The Hub sends the invitations.

> [!WARNING]
> Add only people you trust, and never share a terminal MCP. With such an MCP, a person controls your computer as your user.

## Invite a person

```bash
hub users allow person@example.com --mcp time
```

The Hub saves the person and WorkOS sends an invitation email. If the email cannot be sent, the person stays on the list and you see the reason. Send it again with:

```bash
hub users invite person@example.com
```

The person must log in with exactly this email, and the email must be verified. They then add the address of the MCP to their AI app.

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

## See what a person can use

```bash
hub users show person@example.com
hub activity list --user person@example.com
```

The first command shows each tool and where its access comes from. The second one shows the calls.

## If the person already had an app

You may have approved an app of this person by hand before. When you add the person to the list, the access of the person **replaces** that approval. The command warns you if the app loses something.

## Block one app or remove the person

```bash
hub clients revoke CLIENT_ID
hub users remove person@example.com
```

`users remove` blocks **all** apps of the person at once, also apps that you approved by hand. If you add the person again later, you must approve each old app again with `hub clients approve`.

## What a user can do alone

A user can log in to the Hub and use the API for their own data: their profile, their MCPs and their apps. They can disconnect one of their own apps. The app then needs a new login. There is no web page for this yet.

## Let a person help you manage the Hub

First add the person to the users list. A role lets them manage part of the Hub; it does not give them more MCP tools.

```bash
hub roles actions
hub roles create activity-reader --action activity.read
hub users role person@example.com --role activity-reader
```

They sign in at `https://hub.example.com/auth/login` and use the [REST API](../reference/rest-api.md). There are no console management pages yet. Remove their role with `hub users role person@example.com --none`. Review what they granted to others separately; removing their role does not undo those grants.
