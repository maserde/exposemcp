# Access control

ExposeMCP decides access for each tool. A valid login alone gives nothing. The Hub looks up what this client, person or key may use at every request, so a change counts from the next request.

## Where access comes from

```mermaid
flowchart LR
    O[App of the owner] --> OA[Access of this app]
    N[App of a person who is not on the list] --> OA
    U[App of a user] --> UA[Access of the user]
    K[API key] --> KA[Access of the key]
    UA --> S[Direct access + MCP tool groups]
    KA --> S
```

| Who calls | Which access counts | Needs approval |
| --- | --- | --- |
| App of the owner | The access of this one app | Yes, or auto-approval |
| App of a user on the list | The access of the user, the same for all their apps | No |
| App of somebody else | The access of this one app | Yes |
| Script with an API key | The access of the key | No, the key was created with its access |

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

## Approval of apps

Consent and approval answer different questions. On the Hub consent page, the person chooses whether to connect this app to this MCP. The Hub then issues a token. The access rules above still apply.

When an app needs approval, its first MCP request puts it on the waiting list. The owner or a delegate with `clients.read` can see the app, its person, the requested MCP and its redirect addresses. Listed people need a verified and current email. A blocked app stays blocked.

> [!WARNING]
> An app chooses its own name. Check the user and the redirect addresses before you approve it, not only the name.

The waiting list has at most 100 apps. After that, new requests are refused until you approve or remove some.

### Apps that register again

Some apps, such as Gemini, register as a new client each time. With `--remember-app`, such an app keeps its access. The Hub recognizes it by the person and by exactly the same set of redirect addresses. This works only if all these addresses are public HTTPS addresses.

### Auto-approval

Auto-approval lets **the apps of the owner** in without waiting. It is off by default. You can limit it to some MCPs.

It exists for apps that cannot wait for a manual approval. Turn it off right after you connected the app. Access that was already given stays.

## Block and remove

| Action | Effect |
| --- | --- |
| Revoke a client | The app is blocked at once. The owner or a delegate with `clients.manage` and all its resulting access can approve it again. Only the owner can change the owner's clients |
| Remove a client | The Hub forgets it. The app can ask again |
| Revoke an API key | The key is blocked at once, and it can never be active again |
| Remove a user | All apps of this person are blocked at once |
| A user disconnects an app | The Hub ends its grants locally. The app must log in again. The person keeps their access |

## Limits of tool access

Some tools can do the work of others. A terminal tool or a general API tool can make the limits on other tools useless. Read the [security model](security-model.md) before you allow one.
