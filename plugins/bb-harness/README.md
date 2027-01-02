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
it. The sentence is for the agent and is not shown in the thread. No worktree
is made and nothing is started, cloned or reserved. The pickers remember what
you picked as they do for any agent. The project picker's no-project option
reads "Agent chooses" here: with it the thread is filed under no project, the
environment picker is not shown and no hint is sent. From the
CLI the same flags as for any agent say it (`bb thread spawn --machine`,
`--environment`, `--new-environment`, `--environment-provider`); from the
SDK, `environment` on `threads.spawn`.

## Remote chat models

The server uses bundled Pi providers immediately, restores the last validated
catalog from `model-catalog-v1.json` in plugin storage and checks
`https://getbb.app/models/v1/catalog.json` at startup and every 27–33 minutes.
Only the catalog ETag is sent for revalidation, not accounts or selected models.
A successful refresh updates the picker without restarting threads. Set
`BB_HARNESS_REMOTE_MODELS=0` on the server to use only bundled providers.

The web Worker checks the latest npm release of `@earendil-works/pi-ai` on
demand, at most once every 15 minutes after success. It verifies the archive
against npm's SHA-512 integrity value and reads only JSON, never package code.
The first request populates R2. Later requests serve the previous snapshot
while one conditional R2 writer refreshes it. A failed check leaves that
snapshot in place and another request can retry after a minute.

To ship an early model, edit `apps/web/src/server/models/extra-models.ts` on
main. Example entry for `extraModels` (illustrative ID):

```ts
{
  provider: "anthropic",
  extends: "claude-sonnet-5-6",
  id: "claude-sonnet-example",
  name: "Claude Sonnet Example",
}
```

The next web deploy and refresh pick up the edit even if Pi hasn't changed.
Native entries win over extras. Use `overrides` for explicit metadata changes
and `disabledModels` to withdraw a model. Omission alone doesn't delete a
bundled model. To roll back an edit, revert it and redeploy the web Worker.

Only chat metadata is accepted. New IDs need a bundled sibling with the same
provider and API in the upstream compatibility group. Credentials, URLs,
headers and streaming implementations stay local, including for pooled
accounts. Providers with their own dynamic refresh stay under Pi's control.
New protocols and auth flows still require a runtime release.

Before the first Worker deploy, provision the private `MODEL_CATALOG` buckets
`bb-models-staging` and `bb-models` in the respective Cloudflare environments.
Check the endpoint for a 200, then repeat with its ETag in `If-None-Match`
for a 304. No scheduled workflow is needed.

## Web search

`web_search({ query })` runs in the server and needs no machine. It tries, in
order, and uses the first that answers (each within 60 seconds): a ChatGPT
subscription sign-in (the Codex endpoint's own search, with `gpt-6-luna`), the
Account Pooler's ChatGPT accounts, a Claude subscription sign-in (Anthropic's
search tool, with `claude-haiku-5-5`), the Account Pooler's Claude accounts, an
OpenRouter sign-in (OpenRouter's `web` plugin, with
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

### Google AI Ultra usage

A signed-in Google AI Ultra plan shows in the Provider usage plugin, under
"bb harness", with how much of the month's quota is used and when it resets
(`src/google-usage.ts`). Each signed-in account is listed on its own.

### More than one account

A provider can be signed in to with several accounts, say a work and a
personal Claude subscription, or a subscription and an API key. "Add another
account" at the end of the signed-in list asks which provider and signs in to
another of its accounts. A provider with one account keeps its single row; with
more, each account has a row of its own ("Work · Anthropic · Default") and a
menu to make it the default (the account new threads use), rename it, sign in
to it again, or sign out of it. An account whose sign-in ran out and could not
be renewed says so, with "Sign in again" on its row, until it is signed in to
again. An account is named after the email address its sign-in carries
(ChatGPT's does), else "Account 2", "Account 3", ….

A thread picks its account in the model picker: a provider with more than one
account adds an "<provider> account" choice there, for the new-thread picker
on each of the provider's models (`sessionOptions` of the server bridge's
model list) and for a running thread as its `bb/session-options` state. A
thread keeps the account it started on (the default at the time) until it is
switched, also when the default changes later; it moves to the default when
its account is signed out of. The first account's credential is kept under
the provider's id, as before there could be several, and every other one under
`<provider>#<suffix>`, which to pi is a provider of its own
(`src/sign-ins/accounts.ts`): the thread's model names the account, so a
restart keeps it. The Account Pooler's rows take one account, since the pool
picks among its own. From the CLI: `signIns.start` and `signIns.setKey` sign in
to the default account again, add one with `add: true`, or sign in to another
again with `account`; `signIns.signOut` with `account` signs out of one, and `signIns.rename` and
`signIns.setDefault` take `{ provider, account }`. A thread's account is
`bb thread options <thread> --set account:<provider>=<account id>`.

### Through the Account Pooler

While the Account Pooler plugin is on, the first rows are "Claude through
Account Pooler" and "ChatGPT through Account Pooler" (a row already signed in
stays listed when the pool is turned off). Signing in to one asks the pool
for a route of this plugin's own (the discoverable `account-pool.v1.route` RPC)
and keeps no Claude or ChatGPT login here: the pool's hub picks the account for
each request, fails over and renews logins, as it does for Claude Code and
Codex threads. The models are Claude's and ChatGPT's, sent in the request shape
a subscription takes (`pooledSubscription` in the pi-ai patch), without a
ChatGPT account id, which the hub adds for the account it picks. Each request
carries the thread's session (`metadata.user_id` for Claude, the `session-id`
header for ChatGPT), so the pool keeps a thread on one account and its prompt
cache. ChatGPT requests use SSE, since the hub takes no WebSocket. The route is
asked for again every ten minutes. From the CLI:
`bb plugin rpc call bb--harness signIns.start --input-file <file>` with
`{"provider":"account-pool-claude","kind":"subscription"}` or
`{"provider":"account-pool-codex","kind":"subscription"}`.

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
"rollup"`); opening the line shows every row. Between calls the line shows the current thinking heading (or "Thinking…" /
"Working..."), and the timeline shows no second working line under it. A message sent while the turn runs waits below the line until the
agent takes it, without opening the line into its rows.

A script's row is titled with the `description` the model gives the
`codemode` tool, a few plain words like "Reading the config files" (at most
80 characters shown). A script without one is titled from a leading `//`
comment, else "Running script".

What a script prints is kept up to 16,000 tokens (pi-durable's own default is
10,000) unless its first line asks for another limit:
`// @options: {"max_output_tokens": 30000}`. Past the limit the result keeps
the start and the end, saves the full text under the plugin's storage (up to
16 MiB per output, keeping the 20 most recent per thread), and names its id
(`o_42`) so `script_output` can read it by byte offset or search it with
`grep` without running the script again (`src/script-outputs.ts`).
pi-durable has no setting for its default, so the plugin writes the limit into
the script's options line before pi-durable reads it, and when it had to add
that line it leaves it out again in the sandbox, so the line numbers of an
error stay the script's own (`src/code-mode.ts`). A script that fails on a
name that is not defined is told that each script starts from nothing.

In a script, `tools.bb({ method: "help", args: "threads.spawn" })` returns the
whole of one SDK method's arguments and what it returns, and with the name of
an area (`"threads"`) the area's methods. The tool fills in what a call from a
thread nearly always means: `threads.spawn` takes this thread's project and,
for a thread of bb harness, `environment: { type: "project-default" }`;
`threads.send` takes `mode: "auto"`, and a `prompt` in place of `input`;
`threads.list` and `environments.list` take `limit: 100` (`src/bb-tool.ts`).

## Background scripts

A script that has not finished after 30 seconds goes on in the background.
The `codemode` call returns what the script printed so far and a job id
(`j_12`), the turn goes on or ends, and the script keeps running as a job of
its thread. `yield_after_ms` sets another time: `0` for at once, `null` to
wait for the result however long it takes. In a script, `await yieldControl()`
does it now, and `notify(value)` tells the thread something while the script
runs: into the turn that is running, or by waking an idle thread, at most once
a minute.

- **The end.** When a background script ends by itself the thread is told
  once, in a message that begins `[bb background script j_12]`: it joins the
  running turn or opens one. What the script printed before it went to the
  background was in the reply of its call and is not repeated; a long rest
  keeps its start and, mostly, its end. Nothing is sent when the agent already
  read the result, or when the script was stopped. An archived thread is told
  nothing, so no turn opens in it: what its scripts have to say waits until
  the thread is unarchived.
- **Tools.** `jobs_list` lists the thread's background scripts,
  `jobs_output` reads what one printed by `offset` and `max_bytes` (with an
  optional short `wait_ms`), and `jobs_stop` stops one. The output is kept
  per job in a file under the plugin's storage, up to 1 MiB; the last 20 ended
  jobs of a thread stay readable.
- **Limits.** A script that may go to the background is stopped after 1 hour,
  4 hours at most (`// @options: {"timeout_ms": ...}`); a call that waits
  keeps 15 and 60 minutes. Inside such a script `bash` may ask for more than
  600 seconds, up to what the script has left. At most 64 scripts run at once
  on a server (the setting "Scripts running at once", about 14 MB each);
  past it a script is refused, not queued. `store` and `load` keep both
  sides' writes, and a script whose key something else also changed says so
  in its result. What a script stores is there for others once it has ended:
  until then `load` of a key that is missing, and that a running script of the
  thread names in a `store("key", ...)`, throws and names that script instead
  of returning `undefined`.
- **Restarts.** A script is a pi-durable task of its conversation
  (`src/script-jobs.ts`) that owns the journaled run, so it outlives the turn
  that started it. After a restart of the server it is run again from its
  start with the results it already had: finished calls are not made again, a
  command still running on a machine is collected, and the thread is told
  once. A stop that comes before the script runs again also stops that
  command.
- **What the person sees.** A background script is a background task of its
  thread (`local_script`, `src/job-view.ts`): it is listed above the
  composer with its description, how long it has run and Stop, and by
  `bb thread background-tasks`. Stopping the thread's turn does not stop it;
  deleting the thread does.

pi-codemode is patched for this (`patches/@earendil-works__pi-codemode@1.12.0.patch`):
a run reports its output as it is produced, and `notify` and `yieldControl`
reach the host, and `load` of a key the host says is still to be stored
throws.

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
  of the model's window), and the model's cache lasts long enough (below),
  the thread is summarized while the provider still has it in its cache. The
  summary is asked for the way the thread's own requests are made (the same
  messages, session and cache retention, with one more message at the end),
  so everything before that message is read from the cache instead of being
  paid for in full. The next message then starts from a small context.
- On request. `/compact` in the composer, `bb thread compact`,
  `bb thread tell --compact-first`, and the SDK's `threads.compact` and
  `compactFirst` all reach it through bb's own compaction: a turn of its own
  that ends when the summary is in place, or says that there was nothing to
  compact yet.

At rest means: the thread is idle, has no message waiting to be sent, no
question or approval open, and no background task running. A thread that is
not at rest is looked at again every two minutes until ten minutes before its
model's cache runs out (the table below), and then left to the next answer.
An archived thread is left alone.
The time a thread is to be looked at is kept in `harness.sqlite`, so a server
restart in between changes nothing, and a compaction the restart cut off is
carried on.

While the cache has more than ten minutes left, the compaction near the window
and the one on request are summarized from the cache the same way; otherwise
pi-durable's own summarizer writes them.

When the cached summary fails (the provider fails, or what comes back is not a
summary), a thread at rest is left as it is and is not asked again for an
hour; near the window and on request, pi-durable's summarizer takes over.

A compaction shows in the timeline as bb's "Context compacted" notice, as with
other providers. One at rest is attached to the thread's last turn: the thread
is not shown as working and is not marked unread.

Setting the number to 0 turns compaction at rest off and nothing else: the
long cache is still asked for, and the other two compactions are still
summarized from it.

### How long a thread stays in the cache

Every request of a bb harness thread asks for the longest cache its provider
offers, whatever the setting and whatever the thread's size
(`cacheRetention: "long"` in pi-ai, and one field bb harness raises itself).
`src/cache-lifetimes.ts` holds what that is for each provider and model, and
compaction at rest takes its times from it. The lifetime is counted from the
start of the thread's last request, since a provider restarts it whenever the
cache is read.

| Signed in to                              | Models                                                                               | The request asks for                                                                  | Counted on                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Anthropic, API key or Claude subscription | all                                                                                  | `cache_control: { type: "ephemeral", ttl: "1h" }` at every breakpoint                 | 1 hour                                         |
| OpenRouter                                | Claude                                                                               | the same                                                                              | 1 hour                                         |
| OpenAI, API key                           | GPT-5.6 and later                                                                    | `prompt_cache_options: { ttl: "12h" }` (pi-ai asks for `"30m"`; bb harness raises it) | 12 hours                                       |
| OpenAI, API key                           | GPT-5.5, 5.5 Pro, 5.4, 5.2, the 5.1 family, GPT-5, GPT-5 Codex, GPT-4.1              | `prompt_cache_retention: "24h"`                                                       | 24 hours, which OpenAI calls the most it keeps |
| OpenAI, API key                           | other earlier models                                                                 | the same field, which OpenAI lists no longer cache for                                | 5 minutes                                      |
| ChatGPT subscription                      | GPT-5.6 and later                                                                    | nothing but `prompt_cache_key`: the endpoint takes no lifetime                        | 30 minutes, assumed                            |
| OpenRouter                                | OpenAI's GPT-5.6 and later                                                           | `prompt_cache_retention: "24h"`, which OpenRouter does not say it passes on           | 30 minutes, assumed                            |
| OpenRouter                                | OpenAI's earlier models                                                              | the same                                                                              | 5 minutes                                      |
| another provider                          | where pi-ai's catalog states a long lifetime (Claude through GitHub Copilot: 1 hour) | what pi-ai sends for `"long"`                                                         | what the catalog states                        |
| another provider                          | the rest                                                                             | what pi-ai sends for `"long"`                                                         | not known                                      |

From that:

- A thread is looked at ten minutes after its last answer and never later
  than ten minutes before the lifetime ends: up to 50 minutes after the last
  request on a one-hour cache, 20 minutes on a half-hour one.
- A model whose cache lasts 20 minutes or less is never compacted at rest.
  Ten minutes is what "at rest" means here: sooner than that, the person is
  often still reading or writing the next message, and a summary then throws
  away detail they are about to use, at the cost of a request over the whole
  thread. On a five-minute cache there is no moment that is both at rest and
  still cached.
- A model with no known lifetime is never compacted at rest either.

Where the numbers come from (read on 2026-12-05):

- Anthropic: five minutes by default and one hour with `ttl: "1h"`; reading
  the cache restarts its lifetime, also for a request that asks for an hour
  but reads an entry written for five minutes; a longer lifetime must come
  before a shorter one in a request, which is why every breakpoint asks for
  the hour. Writing costs 1.25 times the input price for five minutes and 2
  times for an hour; reading costs 0.1 times, less on some models.
  <https://platform.claude.com/docs/en/build-with-claude/prompt-caching>,
  <https://platform.claude.com/docs/en/about-claude/pricing>
- Claude subscription: Claude Code gives its main conversation the one-hour
  cache within the plan's limits and chooses five minutes itself once the
  plan draws on usage credits, so the hour is taken on both; bb harness
  always asks for the hour. <https://code.claude.com/docs/en/prompt-caching>
- OpenAI: from GPT-5.6 on, `prompt_cache_options.ttl` is `"30m"` (the
  default) or `"12h"`, a minimum the cache is kept; writing costs 1.25
  times the input price for 30 minutes and 2.5 times for 12 hours. Earlier
  models take `prompt_cache_retention`: `"24h"` on the models listed, and
  otherwise a cache kept in memory for 5 to 10 minutes without use, an hour at
  most. <https://developers.openai.com/api/docs/guides/prompt-caching>
- OpenRouter: Claude takes `ttl: "1h"` (five minutes by default). OpenAI's
  models are cached "automatically"; a lifetime is documented only for
  OpenRouter's own explicit breakpoints on GPT-5.6 and later, 30 minutes by
  default. <https://openrouter.ai/docs/guides/best-practices/prompt-caching>

Two rows are assumptions. OpenAI documents no lifetime for the ChatGPT
subscription's endpoint, and pi-ai can send it none; an OpenAI engineer has
said publicly that it keeps a signed-in thread's cache without limit. bb
harness counts on the 30 minutes OpenAI gives the same models by default
through its API. OpenRouter documents none for OpenAI's models reached
without breakpoints, and is counted the same way. Each summary's record says
how much of its request was read from the cache, which is how to check
either.

## What lives here

- `server.ts`: the plugin's server entry. It reads the experiment, then
  registers the provider with a server bridge (`src/bridge.ts`), the sign-in
  RPC (`src/sign-ins/`) and an AI service for thread titles
  (`src/ai-service.ts`).
- `host.ts`: the part that runs on a machine and carries out `bash`, `read`,
  `write`, `edit` and `save_attachment` there. A command is written to a file
  and run with bash by a process of its own that outlives the daemon
  (`src/command-store.ts`, `src/command-runner.ts`): with sh where the
  machine has no bash, which a failed command's last line says. No process
  has the command's text in its arguments, so `pkill -f` and `pgrep -f` in a
  command cannot match the shell that runs it. `BB_THREAD_ID` and
  `BB_PROJECT_ID` are set to the calling thread and its project, so the `bb`
  command line knows them. The command is over when its shell exits: a
  process left in the background keeps running, but nothing reads what it
  still writes to the command's own output. Changes to one file are made one
  after another (`src/file-queue.ts`), so edits a script makes together all
  land. A `read` of a text file over 200,000 characters is refused unless it
  asks for a part with `offset`, so a script cannot take a part for the whole
  and write it back. A `read` of a picture (PNG,
  JPEG, GIF or WebP, told by its bytes) is made smaller there to what the
  thread's model takes (`src/pictures.ts`) and shown to the model as an image;
  in a script the picture follows the script's output and the script gets a
  description of it (`src/read-pictures.ts`). The person sees what the model
  sees: each picture a call the model made shows it (a `read`, or a script's
  reads and `image()`), at most 8 a call, is kept with the thread among its
  project's attachments (`agent/<digest>/<name>`, through the server bridge's
  `writeAttachment`) and shown in the timeline as an image row after the
  call's (`src/shown-pictures.ts`); `bb project attachment download
  <project> <path> --client-file <file>` fetches one by the path its row
  names.
- `app.tsx`, `settings-section.tsx`: the Model sign-ins section of the
  plugin's settings page.
- `src/system-prompt.ts`: what the agent is told, one text per tool mode.
- `src/translate.ts`: pi-durable's conversation entries become bb's thread
  deltas.
- `src/idle-compaction.ts`, `src/cache-lifetimes.ts`, `src/compact-at.ts`:
  compaction at rest and from the cache, how long each provider keeps a
  thread in its cache, and the size at which a large window is compacted.
- `src/plugin-tools.ts`, `src/attachments.ts`, `src/code-mode.ts`,
  `src/bb-tool.ts`, `src/skill-tool.ts`: other plugins' tools, pictures and
  files, scripts, the bb SDK tool and skills.
- `src/picture-shrinker.ts`, `src/picture-worker.ts`: a PNG or JPEG a person
  attaches that is over what the thread's model takes (3.5 MB at most) is made
  smaller to the limits of a `read`, in a worker thread so that the server
  keeps answering (`dist/picture-worker.js`, built by
  `scripts/stage-assets.mjs`). The smaller copy is kept among the project's
  attachments as `<name>-smaller.jpg` (`.png` when it keeps transparency)
  and given to the model, which is told
  the size it was made; the attached file itself is unchanged.

What is not built yet is listed in [GAPS.md](./GAPS.md).

## Using the runtime from another server provider

Inject `HarnessAgents` from `@get-bb/plugins/bb-harness` in a server plugin
gated by `bbHarness`. Register one server provider whose ID is the plugin ID.
Use this factory in its provider registration:

```ts
import type { ServerBridgeHost } from "@get-bb/plugin";
import { agentTool, HarnessAgents } from "@get-bb/plugins/bb-harness";
import { z } from "zod";

// Inside apply(ctx), with HarnessAgents and Threads injected:
const serverBridge = (host: ServerBridgeHost) =>
  ctx.bbHarnessAgents.createBridge(host, {
    instructions: "Help the owner plan this project.",
    capabilities: { webSearch: true },
    async prepareTurn(threadId) {
      const thread = await ctx.threads.get(threadId);
      return {
        sections: { title: "Title: " + thread.title },
        context: "UTC: " + new Date().toISOString(),
        maxTurns: 12,
        compaction: { keepRecentTokens: 16000 },
      };
    },
    tools: [
      agentTool({
        name: "estimate",
        description: "Sum estimated task hours.",
        input: z.strictObject({ hours: z.array(z.number().nonnegative()) }),
        replay: "safe",
        async execute({ hours }, { signal }) {
          signal.throwIfAborted();
          return String(hours.reduce((total, n) => total + n, 0));
        },
      }),
    ],
    settings: { toolExecution: "sequential", retry: { maxRetries: 2 } },
  });
```

See
[the Bots provider](../bots/server.ts) for a complete example. The caller
owns its provider registration and UI; bb harness keeps its own model
catalog, sign-ins, streaming, attachment handling and recovery. Each plugin
gets a separate database under `agents/<plugin>/harness.sqlite`. No shell,
machine, SDK, codemode or arbitrary plugin tools are inherited. Web search
is opt-in. The thread must belong to the provider. Its agent reaches only what
everyone who can write in the thread can reach, like a bb harness thread.

### Keep the prefix stable

- `instructions` is static. Keep tool names, order, descriptions and schemas
  stable too. Providers may include all of these in their cache key.
- `prepareTurn(threadId, model, documents)` runs on a new submission, not on every
  tool round or retry. Its `sections` field is a **complete** map
  (lowercase keys starting with a letter, up to 64 letters, digits, hyphens
  or underscores). Include the human-readable label in the content.
  Omission removes a section. Pi sends changes in place where supported;
  otherwise the harness freezes the leading prompt and places only the
  changes with the next input. Compaction can establish a fresh baseline.
- Put a clock and other per-turn information in `context`. It accompanies
  just the new input, is persisted with it, and is not recomputed when old
  messages are replayed. This is **not** a private channel. Never put secrets
  in any prompt field. Edits or removals don't erase old conversation data.
- The runtime requests long cache retention by default. Providers decide
  cache eligibility, thresholds, lifetime and reuse. Model changes,
  compaction and tool schema edits can require a new prefix.

### Controls and callbacks

- `settings` sets Pi runtime policy at mount: stream transport, timeouts,
  cache retention, thinking budgets and provider retries; durable retry and
  restart limits; progress persistence; context/document retention; tool
  execution order, steering/follow-up queue modes and failed-run behavior.
  The queue settings govern Pi, not bb's outer thread queue.
  `prepareTurn` can set a tool-round ceiling (`maxTurns`) and compaction
  settings, including exact `provider/modelId` overrides. Omit either to reset
  to the runtime defaults. Use the bb picker for model and reasoning choices.
- `agentTool` converts an object schema to JSON Schema and parses arguments
  with Zod before execution. Tools get `threadId`, `callId`, `model`, `documents`, an abort
  `signal`, and `output(text)` for progress. Return text or
  `{text, isError?, terminate?}`. A round terminates without another model
  request only if every call asks to terminate. Set `outputLimits` and
  `executionMode` per tool. Replay is unsafe by default: opt into `safe`
  only for operations that may be repeated after a crash.
- `hooks.beforeTool` returns `{block: reason}` to veto a tool, or undefined.
  `afterTool` observes outcomes. `afterResponse` receives text, stop reason
  and token counts (including `cacheRead` and `cacheWrite`) per provider
  response, not just final answers. `onRunEnd` is best effort, not a durable
  receipt. `beforeCompact` gets a text-only projection and can return
  `{kind: "summary", summary}`, `{kind: "decline"}` or undefined to use
  the built-in summarizer. Hooks run with thread authority, not raw access
  to provider requests, Pi storage, or credentials.

### Toolsets, permissions and delegation

Set `capabilities` to an object or a function of the thread ID returning one.
Omitted capabilities are off. For example, `capabilities: async id => (await read(id)).capabilities`.
The runtime selects tools when accepting a turn and checks permission again
at execution. Keep this stable between turns: changing a set of tool
declarations can invalidate a provider's prefix cache.

| Capability  | Model-facing tools                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| webSearch   | web_search                                                                                                   |
| machines    | machines, thread_environments                                                                                |
| filesystem  | read, write, edit, save_attachment                                                                           |
| shell       | bash                                                                                                         |
| skills      | skill                                                                                                        |
| browser     | browser: open, run, close for a thread-owned headless BB Browser Automation session on a full-access machine |
| pluginTools | dynamic tools offered by installed plugins for this provider and thread                                      |
| bbSdk       | bb: scoped reads by default; normal SDK with the bb harness preset                                           |
| subagents   | delegate, delegated_work                                                                                     |

With the default reviewed profile, except for web search and bb self/help, the harness asks in the thread to approve each built-in or
dynamic call with its arguments. Oversized requests are refused rather than
truncated. Permission is rechecked after approval, even on a scheduled turn.
Disabling a tool does not undo or cancel work already started. This is not
a sandbox. Shell and browser scripts can run code on a machine, and plugin
tools act with the caller's access. Custom tools are trusted plugin code;
the author must implement any approval policy for them.

Delegation uses visible bb child threads with native parent notifications,
not an invisible worker session. The child gets the standard bb harness
provider, model and account route and **its own** tool permissions. It does
not inherit the parent's capability restrictions. The child ID is recorded
in a conversation document (last 32); access to output also checks current
parentage. Spawning and recording the ID are not one transaction. Don't retry
an uncertain spawn: inspect the native thread tree.

### Scripts and message delivery for agent providers

For trusted agents, `runtime: "bb-harness"` uses the harness's live tool mode (code-only by default), normal background scripts, tool instructions and the full `tools.bb` when `bbSdk` is enabled. It does not add the reviewed agent approval hook, including on scheduled work. Thread ownership, live capability checks, machine limits and each tool's own interactions still apply. Tool selection isn't isolation: the SDK, shell, plugins and children may have overlapping authority. This is the preset used by Bots.

Other `createBridge` profiles default to reviewed calls, direct tools and ordinary streaming. Independent opt-ins for those profiles:

```ts
runtime: { toolMode: "both", backgroundJobs: true },
capabilities: { bbSdk: true },
delivery: { mode: "final", quietResponse: "NO_UPDATE" },
```

Choose `direct`, `both` or `code-only`. Scripts can call only exposed tools. Script orchestration, output paging and job management don't require confirmation; nested privileged tools still do. Background scripts use the shared worker limit, provider-specific storage and conversation-scoped job access. A yielded job can report later, while ordinary messages can steer the active run. A background call that needs approval cannot proceed without it.

Enable `bbSdk` with `both` or `code-only` to call `tools.bb` from scripts. The default reviewed profile’s scoped `bb` tool is **not** the full harness SDK. It offers `self`, `help`, project list/get, thread-section list, and thread list/get/search/count/listRunning/childSummary/conversationOutline/output and background-task list. Discovery and results use the restricted catalog. Thread text can contain sensitive information. No service dispatch, writes, settings or machine APIs are exposed through this tool.

Final delivery projects only the settled assistant answer as chat by default. Set `delivery.progress: true` to also register `send_update({ text })` for explicit progress messages. The tool commits a display entry alongside its deduplication record before returning; no draft model text is streamed. The foreground call (direct or nested in a still-attached script) can send any number of distinct updates, each 1–1000 characters. A turn that a person started, or wrote to while it ran, can still publish updates after a job notice joins it. Turns with only quiet inputs or job notices, and detached scripts, cannot. Deduplication resets on the next user input. An exact repeat of the last update is not rendered again as the final reply.

Tool activity, usage, failures and approvals still use normal thread events. An exact trimmed quiet response is suppressed only if no person wrote during the turn. Agent-only input, bb's own messages and messages from other threads don't count as a person. A silent agent-only completion carries `quiet: true` on `thread.idle` so notification consumers can skip it. This does not erase the turn. For a compact native activity disclosure, set `completedTurnDisplay: "flat"` on the provider and `activity: "compact"` on its `ctx.shell.agentPresentation.add({ providerId, icon, threadHeader, activity: "compact" })` registration. The header control is optional. This folds work, not messages. Use `ctx.shell.providerIcon.add` for an icon alone.

### Run Code Mode without a model

Providers using `runtime: "bb-harness"` can set `programTools` to a list of tool names on their agent profile and call the server-local `HarnessAgents.runProgram(threadId, { code, store, signal })`. This runs one async JavaScript body in the shared Code Mode worker pool (5 minutes, 1,000 calls). The conversation must already exist and Code Mode must be enabled. Only listed tools also callable by this agent are offered. `programPluginTools: true` also includes the conversation's plugin tools. For a dry run supply `fixtures` (tool names mapped to JSON responses, even `{}`): every call uses a fixture or throws, with no fallback to live tools. This tests logic, not live access or response shapes. Calls go through Pi's nested tool tasks, hooks and live permission checks. Custom tools receive `program: true`. No model generation or chat entry is created by the runner. A tool itself may spend money or change external state.

The caller supplies isolated JSON state for `load` and `store` and owns persistence of the successful `{ value, store }` result. Await all calls. This is not an interactive script job: no background handoff, notifications or automatic replay after restart. Interrupted runs and tool side effects need reconciliation by the caller.

### Durable conversation state

```ts
import { defineAgentDocument } from "@get-bb/plugins/bb-harness";

const work = defineAgentDocument({
  name: "work",
  schema: z.strictObject({ steps: z.array(z.string()) }),
  initial: () => ({ steps: [] }),
});

// Inside a tool's execute callback:
const before = await documents.read(work);
await documents.update(work, ({ steps }) => ({ steps: [...steps, "review"] }));
```

The third argument to `prepareTurn` and the tool context both expose
`documents`. Handles expire with the callback. The name is local to the Pi
conversation; use a lowercase key like a section key. Reserve `harness-delegations` for the subagent tools. Use strict JSON objects,
synchronous updaters and schemas that validate without changing values.
Updates serialize in Pi commits, not a separate read/write pair. They survive
compaction and restart. A new conversation starts fresh. Keep identity and
schedules that should survive a conversation replacement in plugin storage.
A document update isn't atomic with a network request or tool completion.

### Bounded continuation and post-run work

```ts
flow: {
  maxContinuations: 2,
  async onYield(threadId, answer) {
    const missing = await checkRequiredSteps(threadId, answer.text);
    if (missing.length) return { continue: "Address: " + missing.join(", ") };
  },
  async afterRun(threadId, run) {
    await journal.upsert(run.key, { threadId, text: run.text });
  },
}
```

Unlike the best-effort `onRunEnd` observer, these run as Pi tasks.
`onYield` can request another model pass within the **same** run. It requires
a limit of 1–32 continuations per input. Each pass may incur cost and may
start additional tool rounds; `maxTurns` is a separate tool-round limit.
No continuation is enabled by default. This is not a hidden output channel.
`afterRun` is available alone and runs after a successful answer or terminating
tool round, not on failure. Observe `signal` and make external effects
idempotent with the stable `key`: callbacks may replay on recovery. The
harness and plugin providers share the same runtime builder for storage,
model resolution, prompt preparation, attachments, tool restoration and recovery.

### What stays in bb harness

The service is a projection of Pi Durable 1.12, not a second Pi session API.
The plugin can set policy without owning the runtime or needing a Pi dependency.

| Pi concept                              | Plugin boundary                                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Harness settings                        | `settings` plus per-turn compaction; the harness assembles extensions.                                         |
| Agent model and thinking level          | The bb picker chooses them. `prepareTurn` sees the resolved provider and model ID.                             |
| Tool registry and model-visible tools   | Register custom tools once. Select built-ins via `capabilities`; use `beforeTool` for additional gates.        |
| Request manipulation                    | Use sections and turn context, not provider payload rewrites, headers or credentials.                          |
| Execution environment and durable tasks | No working directory, nested Pi task graph, raw document transactions or private provider handles are exposed. |

Migrating from the branch's first implementation: replace the dynamic
`instructions(threadId)` callback with a fixed string and `prepareTurn`,
replace `action` with `tools: [agentTool(...)]`, and explicitly select
`capabilities: { webSearch: true }` if needed. The first turn after switching prompt formats
can establish a new prefix. It doesn't start a new conversation.
