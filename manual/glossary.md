# Glossary

| Term | Meaning |
| --- | --- |
| **MCP tool group** | A named set of MCPs and tools for users, API keys and apps of the owner, formerly called an access group |
| **Action** | One right to read or change a part of the Hub |
| **API key** | A credential for scripts |
| **Allow** | The button on the consent page. After it, the app of the owner or of a listed person works at once |
| **Client** | An app or script that calls MCPs |
| **Console** | The web interface of the Hub. It can sign in and out. Its management pages are not available yet |
| **Credential** | What a client uses to get access: an OAuth grant or an API key |
| **Disconnect** | A user ends the login of an own app. The app can connect again with a new login |
| **Expose, hide** | Make an MCP public, or private again |
| **Hub** | The public service. It handles login and access |
| **Integration** | A connection to a login provider, Cloudflare or Loki |
| **Invite** | Ask the provider to send an email or get a login link to share |
| **Login provider** | The service that checks who signs in: WorkOS, Keycloak or your own OpenID Connect backend |
| **OAuth grant** | The Hub's record of a person's consent for an app to connect to an address, an MCP or a group link |
| **Management level** | What a Relay lets the Hub change in its MCPs: `off`, `url` or `all` |
| **MCP** | One MCP (Model Context Protocol) server that a Relay offers |
| **MCP group link** | One public address for the tools of one MCP tool group. See [MCP group link](concepts/access-control.md#mcp-group-link) |
| **Owner** | The one person with full Hub management access |
| **Pair, unpair** | Connect a Relay to the Hub, or remove it |
| **Relay** | The private service next to your MCP servers |
| **Remove** (an MCP) | The Hub forgets the MCP, after its Relay no longer offers it |
| **Role** | Built-in `owner` or `user`, or a custom set of Hub management actions |
| **Tool** | One function of an MCP |
| **Uninstall** | Take an MCP out of the Relay configuration. The record in the Hub stays |
| **User** | A listed person. Their apps have the access of the user, and they can have one custom role |
