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

## Compaction

A long thread is summarized so that it keeps fitting its model's window and
stops paying for everything it has ever read. The summary takes the place of
the older messages; the newest stay as they are. There are three occasions:

- Near the window. pi-durable compacts a thread as its requests come close to
  the model's window, and on a window of 1M tokens or more already at 400,000
  (`src/compact-at.ts`). A turn that has to wait for it shows "Compacting
  context" meanwhile.
- At rest. About ten minutes after a thread's last answer, if that answer's
  request was at least as large as the plugin setting "Compact a resting
  thread above this many tokens" (250,000 by default, and never more than 70%
  of the model's window), the thread is summarized while the provider still
  has it in its cache. The summary is asked for the way the thread's own
  requests are made (the same messages, session and cache retention, with one
  more message at the end), so everything before that message is read from the
  cache instead of being paid for in full. The next message then starts from a
  small context.
- On request. `/compact` in the composer, `bb thread compact`,
  `bb thread tell --compact-first`, and the SDK's `threads.compact` and
  `compactFirst` all reach it through bb's own compaction: a turn of its own
  that ends when the summary is in place, or says that there was nothing to
  compact yet.

At rest means: the thread is idle, has no message waiting to be sent, no
question or approval open, and no background task running. A thread that is
not at rest is looked at again every two minutes until its cache is about to
run out, and then left to the next answer. An archived thread is left alone.
The time a thread is to be looked at is kept in `harness.sqlite`, so a server
restart in between changes nothing, and a compaction the restart cut off is
carried on.

It is done only where the model keeps a long cache: an hour for Claude from
Anthropic or through OpenRouter, a day for GPT-5 and GPT-4.1 from OpenAI or
through OpenRouter, and what any other model states if that is at least an
hour. While the setting is above 0, every request of every thread asks for
that long cache. With such a model and a cache still warm, the compaction near
the window and the one on request are summarized from the cache the same way;
otherwise pi-durable's own summarizer writes them.

When the cached summary fails (the provider fails, or what comes back is not a
summary), a thread at rest is left as it is and is not asked again for an
hour; near the window and on request, pi-durable's summarizer takes over.

A compaction shows in the timeline as bb's "Context compacted" notice, as with
other providers. One at rest is attached to the thread's last turn: the thread
is not shown as working and is not marked unread.

Setting the number to 0 turns compaction at rest off, and with it the long
cache and the summaries from the cache; pi-durable's own compaction near the
window stays.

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
- `src/idle-compaction.ts`, `src/compact-at.ts`: compaction at rest and from
  the cache, and the size at which a large window is compacted.
- `src/plugin-tools.ts`, `src/attachments.ts`, `src/code-mode.ts`,
  `src/bb-tool.ts`, `src/skill-tool.ts`: other plugins' tools, pictures and
  files, scripts, the bb SDK tool and skills.

What is not built yet is listed in [GAPS.md](./GAPS.md).
