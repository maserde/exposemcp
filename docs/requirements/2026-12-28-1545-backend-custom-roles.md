# Backend: custom roles

- **Date:** 2026-12-28 15:45 WIB
- **Scope:** Who can manage which part of the Hub
- **Related:** BE-60, BE-62, [BE-65](2026-12-26-1202-backend-user-login.md), [BE-76](2026-12-27-0005-backend-user-login-details.md), [BE-79 to BE-85](2026-12-27-1035-backend-mcp-management.md). Built, see the [result](../implementations/2026-12-28-1706-custom-roles-result.md)

A role decides what a person can **manage in the Hub**. An MCP tool group (BE-62) decides which **MCP tools** a person can use. They stay separate.

## Decisions

### BE-86. The owner can create roles from a fixed list of actions

**Status:** Accepted

**Decision:** A custom role is a name with a set of actions (BE-88). A person on the users list has one custom role or none.

**Rules:**
- `owner` and `user` are built in. Nobody can edit, delete or assign `owner`, and there is exactly one owner.
- A person without a custom role is a `user` (BE-65).
- A person with a custom role keeps "My access" and can disconnect their own clients.
- A role applies to the whole Hub, not to single Relays or MCPs.
- A role that is assigned to somebody cannot be deleted. The Hub refuses and shows how many people have it.
- A change of a role or its assignment counts from the next request.
- Creating and assigning roles are actions too, so the owner can delegate them.

**Why:** ExposeMCP is self-hosted, and each owner shares the work in a different way. With one role per person, one place answers "what can this person do?".

**Alternatives rejected:**
- More fixed roles in code: each new role needs a release.
- Several roles per person: useful only with many people and mixed duties. It can be added later without losing data.
- Roles in WorkOS: they belong to organizations, which the Hub does not use.

### BE-87. Nobody can give more than they have

**Status:** Accepted

**Decision:** The Hub compares every change with the rights of the person who makes it. The owner and the local `hub` CLI have no limit.

**Roles:**
- A person can create, edit, delete or assign a role only if they have **every** action in it. An edit is checked with the actions before and after it.
- They cannot change or remove a person whose role has an action that they do not have.
- They cannot change their own role, neither its assignment nor its actions.

**MCP tools:**
- A person can add only tools that they can use themselves. This applies to users, clients, API keys and MCP tool groups, and to approving or unblocking a client.
- They can assign an MCP tool group only if they can use every tool in it.
- "Include future tools" (BE-21) needs the same setting for that MCP in their own access.
- Removing access needs only the `manage` action.
- Only the owner can change the clients of the owner. Before the first console login of the owner, the Hub recognizes these clients by the saved email.
- Direct access is compared only with direct access. Tools that somebody has through a group are not a reason to give them directly.
- A saved action that this version of the Hub does not know gives no right, and only the owner can give or change a role that has it.

**Why:** without these limits, a person who can create roles or API keys can give themselves everything. Blocking only changes to their own access is not enough, because a new API key is shown to the person who creates it.

**Alternative rejected:** trust everybody who has a `manage` action. Each such action would then be almost equal to full owner rights.

**Consequences:**
- An administrator needs access to a tool before they can give it to others.
- When the owner takes an action or a tool from a person, everything that this person gave to others stays. The owner must review it.
- An API key or a user follows their MCP tool groups. When the owner adds a tool to a group, everybody in it gets the tool, also a key that a limited person created.
- An error names the actions or tools that are missing, and assigning a role returns the user. A person can see these names without the matching `read` action.

### BE-88. The actions, and what stays only for the owner

**Status:** Accepted

**Decision:** Each management route needs exactly one action, or is only for the owner.

| Area | Actions |
|---|---|
| Relays | `relays.read`, `relays.manage` |
| MCPs and tools | `mcps.read`, `mcps.manage` (expose, hide, hostname, input logging, tool review, remove), `mcps.configure` (add an MCP, read, change or uninstall its configuration) |
| Clients | `clients.read`, `clients.manage` |
| API keys | `api_keys.read`, `api_keys.manage` |
| Users | `users.read`, `users.manage` |
| MCP tool groups | `mcp_tool_groups.read`, `mcp_tool_groups.manage` |
| Activity | `activity.read` |
| Integrations and public addresses | `integrations.read` |
| Roles | `roles.read`, `roles.manage` (create, edit, delete), `roles.assign` |

`manage`, `configure` and `assign` include `read` of the same area.

**Only for the owner:**
- Changing integrations and repairing public addresses. A changed login provider could let somebody log in as another person, so changing to another provider works only in the local CLI (BE-97).
- Auto-approval, because it applies only to the clients of the owner (BE-57).
- Changing the Hub key, because it affects every Relay.
- The OpenAPI document.

**New actions must be easy to add:**
- The list is in one place in code. A new feature adds its action there and names it on its routes. It needs no migration and no seeder.
- The owner has every new action at once. Existing custom roles do not get it until somebody adds it to them.
- Renaming, splitting or removing an action needs a migration of the saved roles.

**Why:** the list is short enough to understand, and dangerous work is separate from harmless work. An action works only when a route checks it, so it belongs in code next to the routes.

**Alternatives rejected:**
- The list of actions in the database, filled by a seeder: the code and the database could become different, and each update of the Hub needs one more step.
- Separate actions for create, update and delete. This gives about twice as many actions, and some would be misleading: one route approves, blocks and changes a client.

**Risks:**
- **High:** `mcps.configure` can start programs on the machine of a Relay with management level `all` (BE-79). BE-87 cannot limit this. Give it only to people you trust with that machine. The Hub shows this warning when somebody adds the action to a role.
- **High:** a route without an action check would open management to users. A route that names no action must stop the Hub from starting, and a test calls every route.
- **Medium:** `relays.manage` can pair another machine as a Relay, and that machine then receives the calls to its MCPs.

### BE-89. The audit log names the person who made a change

**Status:** Accepted

**Decision:** Each management change from the console saves the ID and email of the person. For the local `hub` CLI, both are `null`.

**Why:** with several people who manage the Hub, `user` does not say who did it.
