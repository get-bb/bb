---
name: mcp
description: "Lets ChatGPT, Claude, or another MCP client control this bb, and disconnects them. To use an MCP server's tools from bb, use mcp-gateway."
---

# bb MCP server

This plugin lets an MCP client control this bb. It is off by default; turn it on
in Settings → Installed plugins or with `bb plugin enable bb--mcp`.

## Connect an app

`bb mcp status [--json]` prints both addresses.

- **Remote**, `https://<your bb connect address>/mcp`: add it as a custom
  connector in ChatGPT or Claude. It needs a signed-in bb account
  (`bb account login`) and bb connect. The app opens a bb account page where the
  user approves access.
- **Local**, `http://127.0.0.1:<port>/api/v1/plugins/bb--mcp/http/mcp`: apps on
  the same machine need no sign-in and have the same trust as the `bb` CLI
  there. Requests from web pages are refused.

Tell the user what approval grants before they approve: it is all or nothing.
The app can run any `bb` command, see everything in this bb, message agents, and
open terminals that run commands on every machine bb controls.

## Connected apps

- `bb mcp clients [--json]` lists the remote apps with access.
- `bb mcp revoke <grant-id> [--json]` disconnects one, within about a minute.

Plugins can use `Mcp.connection(clientId)` from `@get-bb/plugins/mcp` to
check an OAuth client ID for the current server. It returns the remote
URL and whether the client has a bb grant, not a token or proof of use.

The bb account dashboard shows the same list under Connected apps.

## What the client can call

- `search` finds `bb` commands for a task.
- `read` runs a JavaScript snippet limited to commands that inspect bb. It is
  marked read-only so the app can skip asking; it is not a separate permission.
- `run` runs a snippet that can call any command.

Snippets call `bb.cli([...argv])` or `bb.json([...argv])` in a sandbox on the bb
server, with no network or files. Each gets 25 seconds, 3 seconds of
computation, 64 MB of memory, and 4 `bb` commands at a time.
`bb terminal attach`, `bb plugin dev`, and `bb browser watch` can't run here
because they are interactive or never exit.

The endpoint speaks MCP 2026-07-28, also answers 2025-era clients, and keeps no
sessions.
