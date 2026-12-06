Connect an MCP server to bb once, and its tools are there for your agents. bb keeps the server's address and credentials in one place, so you do not configure each agent on each machine.

This plugin is experimental. Turn it on in Settings → Experiments → MCP connections, or with `bb settings experiment mcpGateway true`.

## What you get

- One list of MCP servers for this bb, managed with `bb mcp-gateway`.
- Header values such as API keys stored encrypted on your bb server. bb shows which headers a connection sends, never their values.
- One MCP address that serves every connection, with each tool named after its connection, as in `linear__create_issue`.
- Servers and clients on either generation of the protocol (2026-07-28, and 2025-11-25 and older) in any combination. bb translates between them, including questions a server asks while a tool runs.

## What is not here yet

Signing in to a server with OAuth, servers started as a local command, the Settings page, and handing the connections to each agent automatically are still to come. For now an agent uses a connection through `bb mcp-gateway tools` and `bb mcp-gateway call`, or you point an MCP client at the address `bb mcp-gateway token` prints.

## CLI

- `bb mcp-gateway add <url> [--name <name>] [--bearer-stdin] [--header "Name: value"]`: connect a server.
- `bb mcp-gateway list`: show the connections.
- `bb mcp-gateway test <connection>`: check that the server answers.
- `bb mcp-gateway tools [<connection>]`: list the tools.
- `bb mcp-gateway call <tool> [--args <json>]`: call a tool.
- `bb mcp-gateway update|enable|disable|remove <connection>`: change a connection.
- `bb mcp-gateway token`: print the MCP address and a short-lived token for it.
