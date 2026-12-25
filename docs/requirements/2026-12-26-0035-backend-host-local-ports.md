# Backend: local ports for host MCPs

- **Date:** 2026-12-26 00:35 WIB
- **Scope:** Which programs on the same machine a host MCP can connect to, MVP
- **Supersedes:** none. Extends BE-20 in [2026-12-25-1817-backend-host-user.md](2026-12-25-1817-backend-host-user.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-51)

## Context

The separate user (BE-20) limits files, but not network connections. Tested on the owner's Mac (macOS 26, 2026-12-26): a host MCP that runs as the separate user could connect to programs on local ports. Some local programs, such as the MCP server of an IDE, accept connections without a login. They run as the owner, so the MCP could work as the owner through them.

## Decisions

### BE-51. The separate user cannot connect to local ports, except approved ones

**Status:** Superseded by BE-53

**Decision:** The host runner blocks new connections from the separate user to this machine with the firewall of the system: `pf` on macOS and `iptables` on Linux. `relay-host approve <mcp> --allow-port <port>` opens one port after a warning.

**Rules:**
- The block covers TCP and UDP, IPv4 and IPv6, and also the machine's own network addresses. The internet and the local network stay reachable.
- Port 53 is always open, because some systems have a local DNS server.
- Others can still connect to a server of the MCP, for example for a login in the browser.
- The runner checks the block with a real connection as the separate user, before every start and every 30 seconds. If the rules are gone, it loads them again. If that does not help, the MCPs of the separate user stop and cannot start.
- The rules do not change a system file. They are removed by `relay-host uninstall`.
- `--as-user` has no block, because this user already has all the access. It cannot be combined with `--allow-port`.

**Alternative rejected:** only a warning. The separate user would not protect the owner while a local program without a login runs, and JetBrains IDEs are such programs.

**Checked (2026-12-26):**
- macOS: `pf` rules for one user work while VPN programs are active, and do not affect the owner.
- macOS with the installed host runner: local ports, IPv6 and the Mac's own address are blocked, the approved port and the internet work, and the MCP cannot change the firewall.
- Linux (Debian container): the complete flow, with removed rules and a firewall that cannot be changed.

**Risks:**
- **Medium:** all MCPs with the separate user share the approved ports, as they share folders. The firewall only knows the user.
- **Low:** when another program removes the rules, local ports are open for up to 30 seconds.
- **Low:** two programs of the same MCP cannot connect to each other through a local port, for example an MCP that controls a browser. Such an MCP needs `--allow-port` and a fixed port.
- **Low:** macOS does not refuse a blocked connection at once. The program waits until its own time limit. The check of the runner therefore adds about 2 seconds to each start on macOS.
- **Low:** Linux needs `iptables`. Without it, MCPs with the separate user do not start, and the log says why.
