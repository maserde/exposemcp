# Backend: folder sharing and warnings for host MCPs

- **Date:** 2026-12-25 23:23 WIB
- **Scope:** What `--allow` and `--as-user` protect on macOS, MVP
- **Supersedes:** part of BE-20 in [2026-12-25-1817-backend-host-user.md](2026-12-25-1817-backend-host-user.md)
- **Superseded by:** [2026-12-26-0106-backend-relay-on-host.md](2026-12-26-0106-backend-relay-on-host.md) (BE-49)

## Context

Tested on the owner's Mac (macOS 26, 2026-12-25) with a temporary separate user and a service started by `launchd`:

| Attempt | Separate user | Owner's user (`--as-user`) |
|---|---|---|
| Read or change approvals, change the runner, stop it, or use `sudo` without a password | Blocked | Blocked |
| Docker socket, project `.env`, list `~/.ssh` | Blocked | Possible |
| Folder in the home folder, shared with an access rule (ACL) | Works | Works |
| `~/.zshrc`, which was not shared | Possible | Possible |
| Read files in Documents | Blocked by macOS | Blocked by macOS |

So a host MCP cannot approve itself directly (BE-17). But to reach a shared folder inside the home folder, the separate user needs the right to pass through the home folder. It can then open every other file there that is readable for everyone, if it knows the path. These can be many files, and some of them can contain secrets.

## Decisions

### BE-49. `--allow` shares a folder with a warning, and does not hide the other files

**Status:** Superseded by BE-53

**Decision:** `--allow <folder>` gives the separate user access to the folder. When the folder is inside a home folder, the runner first shows a warning: the MCP can also open other files there that are readable for everyone, if it knows their path.

**Rules:**
- The runner gives only the right to pass through the parent folders, not to list them. It removes the rights again when the approval is removed.
- Folders that macOS protects, such as Documents and Desktop, are refused with an explanation.
- The `--as-user` warning also says that such an MCP can change the owner's shell files, for example to steal the password at the next `sudo`.

**Why:** It is the simplest solution, and the owner chose it knowing the risk.

**Alternatives rejected:**
- Also run the MCP in the macOS sandbox (`sandbox-exec`): only the shared folder would be open, and a short test worked. But Apple marks the tool as deprecated.
- Share only folders outside the home folder: the owner would have to move projects.

**Risk:**
- **High:** a harmful MCP with one shared folder can read secrets in other files that are readable for everyone, and send them to the internet. To reduce it, remove the "everyone" right from files with secrets, for example with `chmod o-r`.

## Not tested

- Desktop and other protected folders except Documents. They are refused because Apple documents the same protection for them.
- Linux.
