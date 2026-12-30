# Access control

ExposeMCP decides access for each tool. A valid login alone gives nothing. The Hub looks up what this client, person or key may use at every request, so a change counts from the next request.

## Where access comes from

```mermaid
flowchart LR
    O[App of the owner] --> OA[Access of this app]
    N[Person who is not on the list] --> R[Refused after the login]
    U[App of a user] --> UA[Access of the user]
    K[API key] --> KA[Access of the key]
    UA --> S[Direct access + MCP tool groups]
    KA --> S
```

| Who calls | Which access counts | Result |
| --- | --- | --- |
| App of the owner | The access of this one app. A new app gets all known tools of its MCP | Works after **Allow** |
| App of a user on the list | The access of the user, the same for all their apps | Works after **Allow** |
| Anyone else | None | Refused after the login |
| Script with an API key | The access of the key | Works at once, because the key was created with its access |

## Access per tool

You give access to an MCP and choose its tools:

- **Without a choice,** the client gets all tools that the MCP has now.
- **With `--tool`,** the client gets only the tools that you name.
- **With `--future-tools`,** the client also gets tools that appear later.

Without `--future-tools`, a new tool stays blocked until you allow it. An update of an MCP can therefore never silently give a client more power.

A client does not see a blocked tool in the tool list. If it calls the tool anyway, it gets the same answer as for a tool that does not exist.

## MCP tool groups

An MCP tool group was previously called an access group. Its behavior is unchanged.

An MCP tool group is a named set of MCPs and tools. You can give it to users and to API keys. The result is always the **sum** of all groups and the direct access. No rule can take a tool away.

Example: Ana has the group `family` with the MCP `time`, and direct access to one tool of `grafana`. All apps of Ana can use the tools of `time` and this one tool.

A group cannot be given to an app of the owner or to a person who is not on the list.

## Roles are not MCP tool groups

A role controls what a person can manage in the Hub. An MCP tool group controls which MCP tools they or their API keys can use. A custom role adds management actions, not tool access. Delegates can give others only actions and tool access they already hold, and cannot edit their own role or assignment.

## Connect an app

On the Hub consent page, the person chooses whether to connect this app to this MCP. After **Allow**, the app works at once. There is no waiting list and no approval.

The page shows the account, the redirect address, the tools and a warning that the app chose its own name. The Hub checks the person at the login and at every request:

- The owner and people on the users list can connect an app. Listed people need a verified and current email.
- Anyone else is refused after the login. The page shows their email and says that the owner must add it to the users list. The Hub saves nothing. When the owner adds the person, they connect again and it works.
- An app of the owner is refused when the MCP has no known tools. Try again when the MCP is online.
- For a listed person, the consent page says that the owner has given no tools of this MCP.

An app of the owner gets all known tools of the MCP that it asked for. An app that already has access to this MCP keeps its limits. If you removed an MCP from an app, only a new **Allow** gives it back. You can limit an app later with `hub clients access`, or block it with `hub clients revoke`.

> [!WARNING]
> An app chooses its own name, and it works at once after **Allow**. Check the redirect address and the tools before you click, not only the name. Blocking the app later does not undo what it already did.

### Apps that register again

Some apps, such as Gemini, register as a new client each time. The Hub recognizes such an app by itself: a new registration with the same person and exactly the same redirect addresses keeps the access, the limits and the block. This works only if all these addresses are public HTTPS addresses. An app with a local address or an app link, such as `cursor://`, is a new client each time.

The option `--remember-app` is accepted and has no effect.

## Block and remove

| Action | Effect |
| --- | --- |
| Revoke a client | The app is blocked at once. The owner or a delegate with `clients.manage` and all its resulting access can unblock it with `hub clients approve`. Only the owner can change the owner's clients |
| Remove a client | The Hub forgets it. The app can connect again with a new **Allow** |
| Revoke an API key | The key is blocked at once, and it can never be active again |
| Remove a user | All apps of this person are blocked at once |
| A user disconnects an app | The Hub ends its grants locally. The app must log in again. The person keeps their access |

## Limits of tool access

Some tools can do the work of others. A terminal tool or a general API tool can make the limits on other tools useless. Read the [security model](security-model.md) before you allow one.
