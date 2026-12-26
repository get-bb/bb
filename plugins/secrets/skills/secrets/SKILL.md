---
name: secrets
description: "Asks the user for API keys, tokens, or passwords through a secure form that writes them to a dotenv file, so the values never reach the agent. Use whenever a task needs a credential the user has to supply, and instead of asking them to paste one into chat."
---

# Request secrets securely

```bash
bb secret request OPENAI_API_KEY RESEND_API_KEY \
  --purpose "Configure application credentials" \
  --describe OPENAI_API_KEY "OpenAI API key used by the server" \
  --describe RESEND_API_KEY "Resend API key used for transactional email" \
  --write-env .env.local
```

1. Find the variable names in the docs or `.env.example`. Don't open an existing
   env file that holds secrets.
2. Ask for every variable you know of in one request, each with a short plain
   description, plus a purpose and the exact file to write.
3. The command waits until the user submits or cancels.
4. Trust its result: the path, the names, and the added, updated, and unchanged
   counts. Never check with `cat`, `sed`, `env`, or anything else that shows the
   file.

A relative `--write-env` starts at the current directory; an absolute one can be
anywhere on the thread's machine.

## Without an environment

A bb harness thread must name the destination machine and an absolute path. Run
the CLI on any enrolled machine; that machine is _not_ automatically the
destination:

```bash
bb secret request OPENAI_API_KEY --host <machine> \
  --purpose "Configure application credentials" \
  --describe OPENAI_API_KEY "OpenAI API key used by the server" \
  --write-env /home/me/my-app/.env.local
```

A plugin calls the same form through
`plugins.callRpc({ pluginId: "secrets", method: "request", input: { threadId, names: ["OPENAI_API_KEY"], host: "<machine>", writeEnv: "/absolute/path/.env.local" }, outputSchema })`
and gets only metadata back.

## When it fails

- **Duplicate assignments in the file**: fix the structure without reading the
  values, then run the request again.
- **Repeated write conflicts**: run the same request again. Don't fall back to
  asking in chat.
- **Blocked by a sandbox**: the CLI needs loopback access to the bb server.
  Claude's macOS folder sandbox allows it; Linux and other sandboxes may ask for
  approval.
