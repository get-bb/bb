Connect an MCP server to bb once, and its tools are there for your agents. bb keeps the server's address and credentials in one place, so you do not configure each agent on each machine.

This plugin is in early access: it is on for early adopters (Settings → Experiments → Become an early adopter) unless they turn it off, and off for everyone else. Turn it on or off in Settings → Experiments → MCP connections, or with `bb settings experiment mcpGateway true`.

## What you get

- One list of MCP servers for this bb, managed on this page or with `bb mcp-gateway`. Each connection shows whether bb can reach it and which tools it offers.
- Header values such as API keys stored encrypted on your bb server. bb shows which headers a connection sends, never their values.
- Sign-in for servers that use OAuth. A connection that needs it says "Needs sign-in"; you sign in once in your browser, and bb keeps the token, renews it and never shows it to you or to an agent. Sign out on the connection's page.
- A choice of who can use each connection: every project, some projects, one project only, or nobody until you turn it on for a project or a thread. Each tool can be switched off. A thread's context popover (the list icon at the top right of the thread) and its Info tab have an MCP connections section that shows its connections and switches them for that thread only.
- Tools for every agent to find and call a connection's tools, whichever agent it is. A server added in the middle of a conversation works at once.
- A server's question shown to you as a card in the thread that caused it, with the server's name on it.
- A sign-in card in the thread when an agent's call needs a sign-in you have not done yet. Once you sign in, bb runs the call again and the agent gets its result.
- Agents can ask to add, import, change or remove a connection. You get a card in the thread that says exactly what will happen, and nothing changes until you approve. A new connection is proposed for all projects and every thread; on the card you can narrow it to this project, or to this thread only. A key is something you type into a masked field; the agent never sees it. An agent can switch a connection or a tool off for itself without asking.
- Servers that run as a local command on one of your machines. bb shows you exactly what it will run (the machine, the command, its working directory and the names of its environment variables) and starts it only after you approve that; any change asks again. bb starts it when an agent needs it and stops it when nobody has used it for a while. Environment values are stored encrypted and never shown.
- One MCP address that serves every connection, with each tool named after its connection, as in `linear__create_issue`.
- Servers and clients on either generation of the protocol (2026-07-28, and 2025-11-25 and older) in any combination. bb translates between them, including questions a server asks while a tool runs.

## What is not here yet

A local command runs on the machine you name; running it on "the thread's machine" is still to come. You can also point any MCP client at the address `bb mcp-gateway token` prints.

## CLI

- `bb mcp-gateway add <url> [--name <name>] [--bearer-stdin] [--header "Name: value"]`: connect a server.
- `bb mcp-gateway add-command <program> [--arg <argument>]... --machine <name>`: add a server that runs as a command. `approve <connection>` shows what it runs and approves it; `revoke`, `logs` and `set-env` manage it.
- `bb mcp-gateway list [--project <id> | --thread <id>]`: show the connections, or which are on in one project or thread.
- `bb mcp-gateway test <connection>`: check that the server answers.
- `bb mcp-gateway tools [<connection>]`: list the tools.
- `bb mcp-gateway call <tool> [--args <json>]`: call a tool.
- `bb mcp-gateway update|enable|disable|remove <connection>`: change a connection.
- `bb mcp-gateway access <connection> --project <id> --set on|off|default`: choose which projects (or, with `--thread`, which threads) can use it.
- `bb mcp-gateway tool <connection> <tool> on|off`: switch one tool off for every agent.
- `bb mcp-gateway sign-in <connection>`: print the address to open in a browser to sign in. `sign-out <connection>` signs out.
- `bb mcp-gateway token`: print the MCP address and a short-lived token for it.

Run from an agent's thread, the commands that add, remove or give more access show you the same approval card instead of applying the change.
