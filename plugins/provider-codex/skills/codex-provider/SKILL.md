---
name: codex-provider
description: "Explains bb-specific behavior of Codex threads: goals, Persistent reasoning, service tiers, Daybreak, questions and app approvals, and account routing. Use when configuring or troubleshooting a Codex thread in bb, answering its pending requests from the CLI, or finding out why a model, tier, or goal didn't apply."
---

# Codex provider

Inspect the thread before you change or recover it
(`bb thread show <thread-id> --json`). bb needs Codex CLI 0.136.0 or newer.

What Codex offers depends on the signed-in account and machine. Read it there:

```sh
bb provider models codex --environment <environment-id> --json
```

bb accepts a model ID that isn't listed, but that doesn't mean the account can
use it.

## Goals

- Stopping a running thread pauses its goal, so later messages don't restart it.
- `/goal resume` makes a paused, blocked, or usage-limited goal active again,
  and Codex starts on it in that turn.
- `/goal pause` and `/goal clear` don't start a turn. Any other `/goal` text is
  a normal prompt.
- `bb thread clear-goal <id>` removes the goal in any state and waits for Codex
  to confirm.

## Persistent reasoning

For long-running work on models that list `persistent`, pass
`--reasoning-level persistent` to `bb thread spawn` or `bb thread update` (SDK:
`reasoningLevel: "persistent"`). Codex can sleep during the turn: steer it to
wake it early, or stop it to end the turn. It is a reasoning level, not a goal,
so choose another for later turns.

## Service tiers

Pass `--service-tier default|fast|ultrafast` to `bb thread spawn` or
`bb thread tell`. Each model's `supportedServiceTiers` lists what the account
can use. An unsupported tier doesn't fail: the turn runs at the default tier,
and the thread shows a warning that the tier "is not advertised as supported".

## Daybreak

The `daybreak` session option appears only when the account's model list has a
Daybreak program.

```sh
bb thread spawn --option daybreak=true ...
bb thread options --set daybreak=true
```

It applies from the next turn, and Codex remembers it for the thread. Each turn
then asks for the model's Daybreak program, blue when listed and otherwise red.
After it is turned off, turns ask for the standard program. A thread that never
set it leaves the choice to Codex.

In `--json`, `sessionOptions` shows whether a model runs with Daybreak, without
it, or both; `fixed: true` means only the listed value. The
`gpt-daybreak-*-latest` aliases stay selectable only on threads that already use
them.

## Other behavior

- **Editing, rerunning, plans, and compaction** use the core `bb thread`
  commands.
- **Native subagents** are turned off by `Disable provider subagents`. On Codex
  0.145.0 and newer that sets `agents.enabled` and turns
  `features.multi_agent_v2` off for bb sessions; older versions use the legacy
  settings.
- **Switching between local Codex and Account Pooler** copies the whole history
  to the other provider before the next turn. The thread, environment, and
  visible history stay, and so does the original session. A copied goal waits
  for the next explicit turn. If the copy fails, the turn stops with the
  provider's error.

## Read when needed

- [references/interactions.md](references/interactions.md): answering Codex
  questions, Computer Use access, MCP tool approvals, forms, and URL requests,
  especially from the CLI.
- [references/environment.md](references/environment.md): a command in a Codex
  thread is missing a variable, or its `bb` calls aren't attributed to the
  thread.
