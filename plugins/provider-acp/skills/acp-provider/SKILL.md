---
name: acp-provider
description: "Adds, configures, and troubleshoots ACP agents in bb: OpenCode, Grok Build, Antigravity, omp, Hermes, fx, agents from the ACP registry, and custom ones. Use when one is missing or fails to start, when its models, modes, reasoning levels, permissions, tools, or usage look wrong, or when adding an agent bb doesn't ship."
---

# ACP providers

What an ACP agent offers depends on the machine it runs on. Start by looking at
the machine or environment in question:

```sh
bb provider list --all --environment <environment-id>
bb provider models <provider-id> --environment <environment-id>
```

## Which agents appear

| Provider ID                                                                | Listed when                                                             |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `acp-grok` (Grok Build)                                                    | always                                                                  |
| `acp-opencode`, `acp-omp`, `acp-hermes-agent`, `acp-antigravity`, `acp-fx` | `opencode`, `omp`, `hermes`, `agy`, or `fx` is installed on the machine |
| `acp-<agent-id>`                                                           | added from the registry or as a custom agent                            |

Hide one with `bb provider disable <provider-id>` and bring it back with
`enable`. The CLI on the machine and other agents are untouched.

bb asks opencode, omp, Hermes Agent, and Antigravity whether they support
forking the first time a thread runs on a machine, and hides Fork if they don't.

## Add an agent from the ACP registry

```sh
bb acp registry [--refresh] [--json]
bb acp add <agent-id>
bb acp remove <agent-id>
```

- `registry` gives each agent a status: `available`, `added`,
  `update available`, `built in` (bb ships it), or `manual install` (it comes
  only as a binary).
- `add` on an agent you already have moves it to the registry's current version
  and keeps fields edited by hand.
- An added agent runs through `npx -y` or `uvx` on the thread's machine, which
  needs Node.js or uv.
- The list is cached for six hours. When the registry can't be reached, bb shows
  the saved copy and the reason.

## Rules

- An ACP agent reports its own models and may reject others. For OpenCode, add a
  model to OpenCode's config, not to bb's `customModels`.
- Never print API keys while diagnosing a sign-in.

## Read what the task needs

| Task                                                                                      | Read                                                                           |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| OpenCode models, agent modes, agent files, permissions, launch variables                  | [references/opencode.md](references/opencode.md)                               |
| Reasoning levels missing or unknown, a model probe failing, Grok Build models and sign-in | [references/models.md](references/models.md)                                   |
| Approvals, bb tools missing in an agent (Antigravity), a folder's `.mcp.json` servers     | [references/permissions-and-tools.md](references/permissions-and-tools.md)     |
| A steered message cancels or waits, compaction rows                                       | [references/messages-and-compaction.md](references/messages-and-compaction.md) |
| OpenCode Go or Antigravity quota                                                          | [references/usage.md](references/usage.md)                                     |
| Add an agent that isn't in the registry, or change its launch flags                       | [references/custom-agents.md](references/custom-agents.md)                     |
