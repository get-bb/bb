# OpenCode

These notes also apply to a custom agent with `dialect: "opencode"`.

## Contents

- Models
- Agents are modes
- Agent files in another folder
- Permissions
- Launch variables

## Models

The list mirrors the OpenCode catalog:

```sh
bb provider models acp-opencode --environment "$BB_ENVIRONMENT_ID"
bb thread spawn --provider acp-opencode --model <provider/model>
```

OpenCode can change its list after a session starts, so each catalog refresh
waits up to 10 seconds for a change to the model IDs, and otherwise uses the
list it has.

## Agents are modes

OpenCode's primary agents are the `mode` session option, not models:

```sh
bb provider models acp-opencode --project "$BB_PROJECT_ID"
bb thread spawn --provider acp-opencode --option mode=<agent>
```

bb asks OpenCode in the directory the thread will run in: the project's checkout
for a new thread, the environment's directory otherwise. Agents from the
OpenCode config directory and the project's `.opencode/` therefore both appear.
A new agent file shows up once the stored list is ten minutes old and is read
again. Other ACP agents are asked once per machine.

## Agent files in another folder

OpenCode doesn't read folders such as `.agents/agents/`. Point it at one with
`OPENCODE_CONFIG_DIR`, as a machine variable or in a custom agent's `env`. A
relative value resolves in each thread's folder, so `.agents` lists every
project's own `.agents/agents/*.md`:

```sh
printf '.agents' | bb machine env set OPENCODE_CONFIG_DIR
```

Every file there must be a valid OpenCode agent file. OpenCode refuses to start
on one it can't parse, such as `tools` written as a comma-separated list.

## Permissions

bb applies the thread's permission mode:

- `accept-edits`: OpenCode edits files without asking, and asks before shell
  commands, web fetches, and paths outside the folder. bb shows those as
  approvals.
- `full`: all four are allowed.

Changing the mode restarts the OpenCode session and restores the conversation.

OpenCode 1.x reads the policy from `OPENCODE_PERMISSION`, which bb sets and
OpenCode merges over the `permission` keys of its config. OpenCode 2.x ignores
that variable, so bb writes the rules (`edit`, `shell`, `webfetch`, and
`external_directory`, each on `*`) to the session with
`opencode api PATCH /api/session/<id>` before the first prompt, ahead of the
session's other rules.

In `accept-edits`, the session fails to start when the launch command doesn't
end in `acp` or OpenCode 2.x rejects the rules, rather than running without
them. In `full` such a launch command only logs a warning once.

## Launch variables

bb always starts OpenCode with `OPENCODE_CLIENT=acp` and
`OPENCODE_ENABLE_QUESTION_TOOL=false`, over inherited and custom values. Native
questions have no handler in bb; agents use the ask-user-question plugin's
`AskUserQuestion` tool instead. OpenCode's config files are not changed.
