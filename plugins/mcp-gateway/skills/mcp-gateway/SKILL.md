---
name: mcp-gateway
description: Connect MCP servers to bb, list their tools and call them with bb mcp-gateway. Use when the user asks to add, test, use or remove an MCP server or connection in bb.
---

# MCP connections

bb keeps one list of MCP servers ("connections") and reaches them for you. A connection's tools are named `<short name>__<tool>`, for example `linear__create_issue`.

The plugin is experimental: `bb mcp-gateway` exists only while the `mcpGateway` experiment is on (`bb settings experiment mcpGateway true`).

## Use a connection

- `bb mcp-gateway tools [<connection>] [--json]` lists the tools. `--json` includes each tool's input schema.
- `bb mcp-gateway call <tool> [--args '<json object>'] [--json]` calls one. It exits 1 when the tool reports an error.

A tool whose server asks the user a question while it runs fails with a message that says so; bb cannot show such a question from the CLI yet.

## Manage connections

- `bb mcp-gateway list [--json]`
- `bb mcp-gateway add <url> [--name <name>] [--slug <short name>] [--header "Name: value"]... [--bearer <token>] [--era auto|modern|legacy] [--json]`
- `bb mcp-gateway update <connection> [--name] [--url] [--header]... [--bearer] [--clear-headers] [--era]`
- `bb mcp-gateway enable|disable|remove <connection>`
- `bb mcp-gateway test <connection>` connects once and reports the server's name, protocol version and tool count. It exits 1 when the server cannot be reached.

`<connection>` is the short name or the id from `list`.

Rules:

- Only remote servers over HTTP are supported. A server that needs an OAuth sign-in or runs as a local command cannot be added yet.
- Never put a secret on the command line. Pipe a token: `printf '%s' "$TOKEN" | bb mcp-gateway add <url> --bearer-stdin`. If the user has not given you the token, ask them to run the command themselves.
- Header values are write-only. `list` shows header names. To change a value, set the headers again with `update`; `--header` and `--bearer` replace every stored header.
- The short name cannot be changed after adding, because it is part of every tool name. Choose it with `--slug`, or let bb make one from the name.
- `--era` is for a server that misreports what it speaks. Leave it at `auto`.

## Point an MCP client at bb

`bb mcp-gateway token [--thread <id>] [--ttl 1h] [--json]` prints the MCP address on this machine and a token. The client sends the token in the `x-bb-mcp-token` header. The address serves every connection; add `?connection=<short name>` for one connection with its original tool names, resources and prompts. The address answers only on this machine or through bb's own sign-in, and the token expires (1 hour by default, 24 hours at most).
