# Security model and known risks

ExposeMCP controls who can reach a tool. It does not control what the tool does. Read this page before you expose an MCP that can change data or run commands.

## What ExposeMCP protects

- **No open port at home.** The Relay connects out to the Hub. The Hub is reachable only through the tunnel.
- **Private by default.** An MCP starts hidden. [Access rules](access-control.md) decide who can connect an app and who gets future tools.
- **Secrets stay on the Relay.** The Hub never saves an MCP secret.
- **Both sides prove who they are.** The Hub and the Relay check each other with key pairs at every connection.
- **A leaked database is not enough.** API keys are saved as hashes, and integration secrets are encrypted with a key outside the database.
- **Every call is recorded** with its client, tool and result, but without the content of the result.

## What ExposeMCP does not protect

### MCPs are not isolated

An MCP that starts as a program runs with your user rights. It can read or change everything that you can, including files, keys and the secrets of other MCPs. Run only code that you trust, and pin package versions.

### Terminal tools give full control

An MCP that can run commands gives everyone with access full control of the computer as your user. If this user can manage Docker on the Hub host, the MCP can also change the Hub. Keep such an MCP hidden.

### Limits per tool can be avoided

A general tool, such as "run SQL" or "call any API", can do the work of blocked tools. A limit on other tools does not help if a general tool is allowed.

### Management level `all`

At the level `all`, whoever controls the Hub can run programs as your user on the machine of the Relay. The encryption of secrets does not prevent this. Use `off` or `url` when you can.

### Custom roles

- `mcps.configure` can start programs on a Relay with management level `all`. Give it only to people you trust with that machine.
- `relays.manage` can pair another machine as a Relay. That machine then receives the calls to its MCPs.
- Taking away a role or action does not undo access the person already gave to others. Review those grants separately.

### Cloudflare can read the traffic

HTTPS ends at Cloudflare. The tunnel does not hide requests or tool results from Cloudflare.

### Known secrets are masked, others are not

The logs hide known secret fields and the secrets of an MCP. Hiding is not perfect. If you record inputs, a secret that a person typed can be in the log.

## Rules for safe use

### 1. Check before you click Allow

A new app that you sign in to as the owner works at once and gets all known tools of the MCP. Check the redirect address and the tools on the consent page. Limit apps of terminal or database MCPs with `hub clients access`.

### 2. Allow only people you trust

All apps of a user get the access of the user. Never allow a terminal MCP for another person.

### 3. Check how the login provider verifies email

Use a provider that checks control of each email address. A false verification can give someone else the owner's access. A login link contains no secret and grants no access by itself.

### 4. Protect the Docker account

Whoever can run commands in the Hub container controls the Hub.

### 5. Protect the files that you create

Run `chmod 600` on `mcp.json` and `.env` on the machine of the Relay. The Relay protects only the files that it creates itself.

### 6. Keep exports and passwords apart

An export contains all keys. With the export and its password, somebody has everything.

## If a part is compromised

| Compromised | What the attacker can do |
| --- | --- |
| Access token of one app | Use its allowed tools at one MCP until expiry, a block or the end of the grant |
| API key | Use the tools of this key, until you block it |
| Relay host | Everything that your user can do there, including all MCP secrets |
| Hub host | Call the tools of all Relays, and change MCPs as far as each management level allows |
| Copy of the Hub database | Read names, emails and rules. Not the integration secrets |

The steps for each case are in [Rotate keys and recover](../guides/rotate-and-recover.md).

## Report a vulnerability

Use [private vulnerability reporting on GitHub](https://github.com/maserde/exposemcp/security/advisories/new). Do not open a public issue.
