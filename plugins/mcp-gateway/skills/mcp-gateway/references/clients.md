# Pointing an MCP client at bb

```sh
bb mcp-gateway token [--thread <id>] [--ttl 1h] [--name <client>] [--json]
bb mcp-gateway tokens [--json]
bb mcp-gateway revoke-token <id>
```

`token` prints an MCP address on this machine, a token, and the token's ID. The
client sends the token in the `x-bb-mcp-token` header. It expires after 1 hour
by default and 24 hours at most.

- The address serves every connection, with namespaced tools, resources, and
  prompts. Add `?connection=<short name>` for one connection with its original
  names and extensions.
- It answers only on this machine or through bb's own sign-in.
- `tokens` lists those that haven't expired, without their secrets.
  `revoke-token` ends one's calls and sessions at once. It is for the user in
  their own terminal and is refused from a thread.

Use a printed token as bb's owner (a browser or signed-in client), not through a
machine's daemon proxy. Owner access also accepts a native token for the
server's own host, never for another.

Agents get their own token for their thread and machine, including ACP agents
that only support stdio MCP. Don't copy those between machines. Archiving or
deleting the thread revokes them.
