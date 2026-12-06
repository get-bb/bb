---
name: mcp-gateway
description: Use the MCP servers connected to bb, and connect, test or remove one. Use when a task needs a tool from an MCP server, or the user asks to add, test, use or remove an MCP server or connection in bb.
---

# MCP connections

bb keeps one list of MCP servers ("connections") and reaches them for you. A connection's tools are named `<short name>__<tool>`, for example `linear__create_issue`.

The plugin is experimental: `bb mcp-gateway` exists only while the `mcpGateway` experiment is on (`bb settings experiment mcpGateway true`).

## Use a connection

With tools, when you have them:

- `bb_mcp_list_connections` lists the connections.
- `bb_mcp_search_tools` finds tools by words in their names and descriptions and returns each one's full name and input schema. Leave `query` out to list them all.
- `bb_mcp_call_tool` calls one by its full name with `arguments` matching its input schema.
- `bb_mcp_test_connection` checks that a server answers.

Or with the CLI:

- `bb mcp-gateway tools [<connection>] [--json]` lists the tools. `--json` includes each tool's input schema.
- `bb mcp-gateway call <tool> [--args '<json object>'] [--json]` calls one. It exits 1 when the tool reports an error.

A connection added while you work is usable at once this way; you do not need a new session.

When a connection needs an OAuth sign-in, bb shows the user a sign-in card in your thread the moment your call needs it, and runs the call again once they have signed in. `bb_mcp_call_tool` then returns a notice that the request is shown and the result arrives later as a message; through your own MCP client the call simply takes longer. If the call ends with `… did not finish signing in`, the user chose not to: do not call that connection again until they say so. Outside a thread (the CLI in a terminal), the call fails with `<name> needs you to sign in` instead: follow "Sign in to a server" below.

When a server asks the user a question while a tool runs, bb shows the question to the user in your thread. `bb_mcp_call_tool` then returns a notice that the request is shown, and the tool's result reaches you later as a message: do not call the tool again and do not guess the answer. Outside a thread nobody can be asked, and the call fails with a message that says so.

## Manage connections

- `bb mcp-gateway list [--json]`
- `bb mcp-gateway add <url> [--name <name>] [--slug <short name>] [--header "Name: value"]... [--bearer <token>] [--era auto|modern|legacy] [--json]`
- `bb mcp-gateway update <connection> [--name] [--url] [--header]... [--bearer] [--clear-headers] [--era]`
- `bb mcp-gateway enable|disable|remove <connection>`: `enable` and `disable` set the connection's default for every project.
- `bb mcp-gateway access <connection> [--project <id> | --thread <id>] [--set on|off|default]`: show who can use a connection, or switch it for one project or one thread. A thread's switch wins over its project's, which wins over the default.
- `bb mcp-gateway tool <connection> <tool> on|off`: switch one tool off (or back on) for every agent. `<tool>` is the server's own name, without the `<connection>__` prefix.
- `add` and `update` take `--home <project id>` to make a connection exist in one project only (`--home global` for every project). `add --off` adds it switched off until a project or thread turns it on.
- `bb mcp-gateway test <connection>` connects once and reports the server's name, protocol version and tool count. It exits 1 when the server cannot be reached or needs a sign-in, and says which.

`<connection>` is the short name or the id from `list`.

Rules:

- Only remote servers over HTTP are supported. A server that runs as a local command cannot be added yet.
- Never put a secret on the command line. Pipe a token: `printf '%s' "$TOKEN" | bb mcp-gateway add <url> --bearer-stdin`. If the user has not given you the token, ask them to run the command themselves.
- Header values are write-only. `list` shows header names. To change a value, set the headers again with `update`; `--header` and `--bearer` replace every stored header.
- The short name cannot be changed after adding, because it is part of every tool name. Choose it with `--slug`, or let bb make one from the name.
- `--era` is for a server that misreports what it speaks. Leave it at `auto`.

## Copy connections from an agent

1. List first: `bb mcp-gateway import [--machine <name-or-id>] [--project-path <absolute-path>] [--json]`. The machine defaults to the one running bb, or the first online machine. The project path is on that machine. The scan checks Claude Code, Codex, OpenCode and Gemini CLI settings. It does not edit them or run the servers.
2. Review the names, addresses, and headers to re-enter with the user. Use the same machine and project path with `--apply <key> [<key> ...]` to copy selected definitions, or `--all` if the user wants all eligible entries. An import re-reads the files and skips changed definitions and addresses already connected. Imported connections are on for every project unless you pass `--home <project-id>` or `--off`.
3. Tell the user which header names need values. To check the remaining names later without a scan, use `bb mcp-gateway import --needs-values <connection> [--json]`. They can open the connection in Settings → MCP connections and choose **Enter values**. Never ask for a token in chat, copy an environment variable reference, or read an agent's file to recover a key. To check the server after configuration, use `bb mcp-gateway test <connection>`.

Settings → MCP connections → Import offers the same scan and checklist. The copy does not replace or disable the original. Remote addresses will be used **from the bb server**. Local commands and explicit legacy SSE endpoints appear in the list but cannot be imported. If an address contains credentials, ask for a clean endpoint instead.

## Sign in to a server

A server that uses OAuth shows as needing a sign-in in `test`, and `list` says `signed in` once it has one. You cannot sign in for the user: you start the sign-in and they finish it in a browser.

- `bb mcp-gateway sign-in <connection> [--origin <address>] [--json]` prints an address. Give it to the user as a link and ask them to open it and sign in. It works for 10 minutes. bb stores the token itself; it is never printed, and there is no command that reveals it.
- `--origin` is the address the user opens bb at, for example `https://you.getbb.app`. The sign-in comes back to that address, so it must be one of this bb's own addresses or this machine. Without it bb uses its public https address when it has one, and otherwise this machine.
- If the browser ends on a page that does not load (bb is on another machine than the browser), ask the user for the address the browser ended on and run `bb mcp-gateway finish-sign-in '<that address>'`.
- If the command says the service does not let bb register itself, it prints a redirect address. The user has to create an OAuth app at that service with that redirect address and give you its client ID: `bb mcp-gateway sign-in <connection> --client-id <id>`. For an app with a secret, have the user pipe it: `printf '%s' "$SECRET" | bb mcp-gateway sign-in <connection> --client-id <id> --client-secret-stdin`.
- `bb mcp-gateway sign-out <connection>` withdraws the token at the service when it can and deletes it from bb.

After the user has signed in, `bb mcp-gateway test <connection>` exits 0 and the tools are there.

## Point an MCP client at bb

`bb mcp-gateway token [--thread <id>] [--ttl 1h] [--json]` prints the MCP address on this machine and a token. The client sends the token in the `x-bb-mcp-token` header. The address serves every connection; add `?connection=<short name>` for one connection with its original tool names, resources and prompts. The address answers only on this machine or through bb's own sign-in, and the token expires (1 hour by default, 24 hours at most).
