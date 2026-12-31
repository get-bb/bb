# Permissions, bb tools, and MCP servers

OpenCode's own permission rules are in [opencode.md](opencode.md).

## Approvals

- In `accept-edits`, when an agent asks before editing or deleting a file inside
  the thread's writable folders, bb approves it. Edits elsewhere, commands, and
  other tools show as approvals.
- **For session** is remembered by bb for that thread's ACP session. bb answers
  with the agent's allow-once option and approves later requests for the same
  command, write scope, or tool. It sends an allow-always option only when the
  agent offers no allow-once, so agents don't write the grant to their global
  config and a new thread asks again.
- Grok Build asks before every file edit and runs commands it considers safe
  without asking. After a denied approval it ends the turn and waits. Its
  question tool appears as a bb question.

## bb's own tools

bb's tools come from the `bb-bridge` MCP server. They run without asking in
every mode when the request names one in its tool `name` field
(`mcp_bb-bridge_<tool>` or `mcp__bb-bridge__<tool>`) with no tool kind or kind
`other`. A request that names the tool only in its title still asks, because the
model can write titles.

**Antigravity** silently drops tools from a long list: it takes definitions
smallest first up to a budget shared by every MCP server. In its threads
`bb-bridge` therefore lists only `update_environment_directory`,
`AskUserQuestion`, other tools marked always listed, `bb_search_tools`, and
`bb_call_tool`. The agent finds the rest with `bb_search_tools` and runs them
with `bb_call_tool` (`{ name, arguments }`). The timeline shows the tool that
ran. `.mcp.json` and plugin MCP servers still share the budget. Other agents
list every bb tool.

## Servers from .mcp.json

Every ACP thread gets the servers in its folder's `.mcp.json`, next to
`bb-bridge`. bb reads the file when a session starts, resumes, or forks, so
edits apply to the next session.

- `${VAR}` and `${VAR:-default}` expand from the agent's environment in a
  command, args, env, URL, and headers. A server with an unset variable and no
  default is skipped.
- A relative command resolves against the thread's folder and `PATH`.
- `http` and `sse` servers are passed only when the agent advertises that
  transport.
- A server named `bb-bridge` is skipped.

Each skipped server, and a file bb can't read, shows as a warning in the thread.
