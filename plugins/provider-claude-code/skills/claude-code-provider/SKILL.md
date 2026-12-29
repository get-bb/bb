---
name: claude-code-provider
description: "Configures and troubleshoots Claude Code threads in bb: approvals, sandbox, subagents, Fast mode, login, and slash commands."
---

# Claude Code provider

```sh
bb plugin config provider-claude-code
bb plugin config provider-claude-code set <key> <value>
```

Settings apply to every Claude Code thread. Don't change one, or restart an
unrelated thread, just to answer a question.

## Settings

| Key                          | Default | What it does                                                                                                                | Applies                            |
| ---------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `sandboxEnabled`             | `true`  | Runs Bash in bb's sandbox in Accept Edits and Approve for me. `false` uses Claude Code's own approvals and sandbox settings | on: next turn; off: restart        |
| `fullAccessApprovalsEnabled` | `false` | Shows Claude Code's own prompts in Full Access                                                                              | next turn                          |
| `subagentsDisabled`          | `false` | Removes the native Agent, Task, and ListAgents tools                                                                        | restart; blocked at once           |
| `disable1MContext`           | `false` | Sets `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`                                                                                     | restart                            |
| `chromeEnabled`              | `false` | Starts with `--chrome`. The machine needs the extension and a claude.ai login                                               | restart                            |
| `artifactsEnabled`           | `false` | Gives threads the `Artifact`, `ArtifactComments`, and `ArtifactData` tools                                                  | restart                            |
| `commandDescriptionsEnabled` | `false` | Titles Bash rows with Claude's description instead of the command                                                           | next message; old rows keep theirs |

"Restart" means bb restarts that thread's Claude process before its next turn
and keeps the conversation.

A model change applies without a restart, except when `claude` is a wrapper
script, which may pick the account or endpoint from `--model`. bb then restarts
Claude through the wrapper before the next turn; a message sent into a running
turn keeps that turn's model.

### Notes

- **Full Access** approves every request by default, so unattended threads never
  wait. With `fullAccessApprovalsEnabled`, `permissions.ask` rules, PreToolUse
  hooks that answer `ask`, and built-in safety checks (such as `rm` on a
  possibly empty variable) ask again. When bb runs as root, Full Access always
  approves, because Claude Code refuses `bypassPermissions` there.
- **Full Access** uses Claude Code's own sandbox settings, so switching a
  running thread to it also restarts Claude.
- **Artifacts** let Claude publish private pages to claude.ai without asking.
  The account's plan and organization policy still decide whether the tools
  load. When the setting is off, bb leaves an inherited `CLAUDE_CODE_ARTIFACT`
  alone.

## Fast mode

Pick Fast in the model picker, or pass `--service-tier fast` to
`bb thread spawn` or `bb thread tell` (from the next turn; `default` turns it
off). It works on supported Opus models with eligible access, is billed at
premium rates, and needs usage credits on a subscription. It doesn't change the
user's Claude defaults.

## Sign in without a browser

bb passes only `BB_CLAUDE_CODE_EXECUTABLE` and `CLAUDE_CODE_OAUTH_TOKEN` to the
CLI. For a machine with no interactive login, the user makes a token with
`claude setup-token`. That token can't read plan usage, so Provider usage shows
an error for that machine instead of limits.

## Slash commands

Claude Code's own commands, including bundled skills such as `/simplify` and
`/code-review`, appear in the composer's `/` menu, `bb project commands`, and
`bb thread commands`. Each thread refreshes them when a turn starts.

Left out on purpose: commands for settings bb manages (`/model`, `/config`,
`/fast`), terminal-only commands (`/doctor`), and bb's own skills. With **No
project** selected, only global commands appear.

## Answer an MCP server's request

It shows as a `provider-claude-code/mcp-elicitation` card that names the server.

```sh
bb thread interactions list <thread>
bb thread interactions respond <interactionId> <thread> --value '<json>'
```

- Form: `{"action":"accept","content":{...}}`, checked before it reaches the
  server.
- URL: `{"action":"accept"}`, after opening it.
- Otherwise: `{"action":"decline"}`, the only choice for a schema bb can't show.

Stopping the turn answers `cancel`.

## Also true

- Plans, message editing, and compaction use the core `bb thread` commands.
- Claude Code accepts model IDs that aren't listed. Check that they work on the
  machine that runs the thread.
- Context breakdowns come from a separate fork of the saved conversation. They
  never reach, delay, or restart the live session.
