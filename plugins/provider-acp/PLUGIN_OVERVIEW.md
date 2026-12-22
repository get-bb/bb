Use one bb workspace with the coding agents you already run on your machine. This plugin connects bb to agents that speak the Agent Client Protocol (ACP). Each agent appears as a provider in the thread composer.

## What you get

- Ready-made providers for Grok Build, opencode, omp, Hermes Agent, Antigravity, and fx.
- The official ACP registry. Add any agent it lists that ships through `npx` or `uvx` with one click in the plugin's settings, or with `bb acp add <agent-id>`.
- A `Custom agents` setting. Add any other ACP agent as a JSON array with an `id`, a `displayName`, and a `command`.
- Permission modes `accept-edits` and `full` for every ACP provider.
- Reasoning levels and a model picker where the agent reports them.
- The agent's own modes in the composer. opencode's are read in the project you are starting a thread in, so custom agents from the project's `.opencode/` directory are listed.
- Skills from the agent's own skill directories, listed next to bb skills.

## How it works

The plugin launches the agent command on the host machine and talks to it over ACP. Grok Build is always visible. The other agents appear after bb finds their command on a connected host. The first time an opencode, omp, Hermes Agent or Antigravity thread runs on a machine, bb asks that agent whether it supports forking and hides Fork if it does not. With `agy` 1.5.28 or newer you can also edit a sent message or fork from an earlier one in an Antigravity thread.

## Requirements

- Install the agent CLI on the host: `grok`, `opencode`, `omp`, `hermes`, `agy`, or `fx`.
- Sign in with the agent's own command, for example `grok login` or `opencode auth login`.
- A custom agent needs a command that starts an ACP server on stdio.
- An agent added from the registry needs Node.js (`npx`) or uv (`uvx`) on the host.
