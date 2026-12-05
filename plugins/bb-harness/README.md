# bb harness

An agent harness tuned for bb, based on pi-durable
(`@earendil-works/pi-durable`). It registers the provider `bb-harness`, shown
as "bb harness" in the model picker.

It is an early adopter feature: the plugin registers nothing until the
`bbHarness` experiment is on (Settings → Experiments, or
`bb settings experiment bbHarness true`). bb reloads the plugin when the
experiment changes, so no restart is needed.

## Where it runs

Inside the bb server, not on a machine. A thread needs no project, no
environment and no machine to start. The agent has no working directory, files
or shell of its own: it reaches the machines enrolled with the server only
through its tools (`machines`, `thread_environments`, `bash`, `read`, `write`, `edit`,
`save_attachment`), each of which names the machine it acts on. One harness
file, `harness.sqlite` in the plugin's data directory on the server, holds every
thread's conversation, and a turn cut off by a server restart carries on from
it.

The New thread composer keeps its project picker and its environment picker for
a bb harness thread, and you pick a project, a machine and a checkout, worktree
or existing environment as for any other agent. The project files the thread.
The rest is a hint and nothing more, because the thread has no environment: the
agent is told once, with the first message, in one sentence that names the
project, the machine, what you picked there and the git remote when bb knows
it, and the message shows a line such as "Hint: bb · new worktree on bee" under
it. No worktree is made and nothing is started, cloned or reserved. The pickers
remember what you picked as they do for any agent. The project picker's
no-project option reads "Agent decides" here: with it the thread is filed under
no project, the environment picker is not shown and no hint is sent. From the
CLI the same flags as for any agent say it (`bb thread spawn --machine`,
`--environment`, `--new-environment`, `--environment-provider`); from the
SDK, `environment` on `threads.spawn`.

## Web search

`web_search({ query })` runs in the server and needs no machine. It tries, in
order, and uses the first that answers (each within 60 seconds): a ChatGPT
subscription sign-in (the Codex endpoint's own search, with `gpt-6-luna`), a
Claude subscription sign-in (Anthropic's search tool, with `claude-haiku-5-5`),
an OpenRouter sign-in (OpenRouter's `web` plugin, with
`anthropic/claude-haiku-5.5`), then Exa's free search, which needs no account
and sends the query to Exa. When all fail it says what each said. A
subscription's token is renewed first if it has run out, the way a model
request renews it. What a search spent is returned with its result, so it is
counted in the thread's usage.

## Signing in

Settings → Plugins → bb harness → Model sign-ins. Sign in to a model provider
with a subscription or an API key. There is one set of sign-ins for the whole
server, sealed in the plugin's data directory; every bb harness thread uses
them. The models you are signed in to are the ones the model picker offers.

## Tool modes

The plugin setting "How the agent calls tools" (a change applies from a
thread's next message):

- Code mode only (the default): the agent writes scripts that call the tools.
  A script can run calls together, and calls bb's SDK through `tools.bb`.
- Code mode and direct tools: it can also call each tool directly.
- Direct tools only: no scripts, and no `bb` tool.

Tools other plugins register with `bb.agents.registerTool` are offered in every
mode, as the plugins' `bb.agents.configure` selects them.

While a turn runs, the timeline shows its work as one line that names what the
agent is doing now (the provider declares `experimental_activeTurnDisplay:
"rollup"`); opening the line shows every row. Between calls the line reads
"Thinking…" or "Working...", and the timeline shows no second working line
under it. A message sent while the turn runs waits below the line until the
agent takes it, without opening the line into its rows.

A script's row is titled with the `description` the model gives the
`codemode` tool, a few plain words like "Reading the config files" (at most
80 characters shown). A script without one is titled from a leading `//`
comment, else "Running script".

## What lives here

- `server.ts`: the plugin's server entry. It reads the experiment, then
  registers the provider with a server bridge (`src/bridge.ts`), the sign-in
  RPC (`src/sign-ins/`) and an AI service for thread titles
  (`src/ai-service.ts`).
- `host.ts`: the part that runs on a machine and carries out `bash`, `read`,
  `write`, `edit` and `save_attachment` there. A `read` of a picture (PNG,
  JPEG, GIF or WebP, told by its bytes) is made smaller there to what the
  thread's model takes (`src/pictures.ts`) and shown to the model as an image;
  in a script the picture follows the script's output and the script gets a
  description of it (`src/read-pictures.ts`).
- `app.tsx`, `settings-section.tsx`: the Model sign-ins section of the
  plugin's settings page.
- `src/system-prompt.ts`: what the agent is told, one text per tool mode.
- `src/translate.ts`: pi-durable's conversation entries become bb's thread
  deltas.
- `src/plugin-tools.ts`, `src/attachments.ts`, `src/code-mode.ts`,
  `src/bb-tool.ts`, `src/skill-tool.ts`: other plugins' tools, pictures and
  files, scripts, the bb SDK tool and skills.

What is not built yet is listed in [GAPS.md](./GAPS.md).
