# Custom ACP agents

Custom agents are a JSON array in the ACP providers plugin's `customAgents`
setting:

```sh
bb plugin config provider-acp set customAgents '[...]'
```

The value replaces the whole array, and `bb acp add` writes to the same setting,
so read the current value first and keep its entries. Changes apply at once,
without a restart.

## Fields

- **Required**: `id` (lowercase letters, digits, and dashes; permanent),
  `displayName`, and `command`. The provider ID is `acp-<id>`. `grok` is
  reserved. An ID of `opencode`, `omp`, `hermes-agent`, `antigravity`, or `fx`
  replaces the shipped agent.
- **Launch**: `args`, `env`, and `cwd`.
- `modelCli`: list and select models through the CLI.
- `reasoningCli`: flags that set reasoning at launch.
- `nativeReasoning`: reasoning through ACP `session/set_config_option`.
- `permissionCli`: flags for the permission mode. `full` holds those for `full`,
  and `workspaceWrite` those for `accept-edits`.
- `dialect` (`grok`, `opencode`, `omp`, `fx`, or `antigravity`): which vendor
  features bb reads. `antigravity` also puts bb tools behind search, and is the
  default when the command is `agy`.
- `providerUsage`: report subscription usage. See [usage.md](usage.md).
- `nativeSkillRoots`: skills to offer in the composer. `user` paths start at the
  machine's home directory and `project` paths at the thread's folder. Each is a
  relative path without dot segments.
- `supportsManualCompaction` (default `false`): offer `/compact`. Set it only
  for an agent that accepts an explicit request.

## Shell wrappers

bb puts `permissionCli` flags after the first `insertAfterArgs` entries of
`args`. The default `0` puts them before all of them, which breaks a wrapper
such as:

```json
{ "command": "/bin/sh", "args": ["-c", "exec agent acp \"$@\"", "agent"] }
```

The shell would read the flag as its own option and exit. Set `insertAfterArgs`
to the length of `args` (here `3`), so the flags arrive in `"$@"`. `modelCli`
and `reasoningCli` flags always go before all `args`.
