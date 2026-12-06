# bb harness: what is not built yet

bb harness is the provider this plugin registers: an agent that runs inside the bb server,
needs no project or machine to start, and reaches machines only through tool calls. This file is
the inventory of what it still lacks, measured against Do Code's agent, which it is modelled on.

Last updated 2026-12-05. Keep it current: move an item when its state changes, and delete it
when it ships.

## Not yet proven

| Item                                                                          | State                                        |
| ----------------------------------------------------------------------------- | -------------------------------------------- |
| A first run against a real model provider (sign-in, a request, token renewal) | not done; every proof so far used a stand-in |
| A real model reading a picture, searching the web, describing a script        | not done                                     |
| A thread making a machine with a real machine provider                        | not done; proven with stand-in providers     |
| A compaction at rest reading its thread from a real provider's cache          | not done; proven with the stand-in's cache   |
| OpenAI taking `prompt_cache_options.ttl: "12h"` as bb harness sends it        | not done; the payload is tested, not the API |
| How long a ChatGPT subscription and OpenRouter keep an OpenAI model's cache   | not measured; 30 minutes is assumed          |

## Follow-ups

Agreed as later work, in rough order of value.

- **Pictures in the agent's replies.** The agent cannot show a picture to the person. Farther:
  it needs a way to put bytes into bb's attachment store from the server and a reply item that
  shows one; a server bridge has neither.
- **Resizing pictures.** A picture `read` from a machine is made smaller on that machine (PNG
  and JPEG, with `jpeg-js` and `pngjs`, as Do Code does). A picture a person attaches is not: one
  over 3.5 MB is not shown and the model is told. Doing it in the server would mean decoding on
  the server's event loop and keeping the smaller copy somewhere, since the conversation keeps
  only a reference to an attachment. A PNG or JPEG over 25 megapixels, and a GIF or WebP over
  3.5 MB, are refused by `read`; Do Code asks ImageMagick, `sips` or `ffmpeg` on the machine for
  the first, bb harness does not.
- **PDFs as documents.** pi-ai takes only text and pictures, so a PDF is named, not read; the
  agent can put it on a machine with `save_attachment` and read it there.
- **The rest of a cut script output.** What a script prints past its limit (16,000 tokens
  unless it asks) is not kept: pi-durable saves the whole text through a writer the server
  bridge does not have, so the result says to print less or ask for more
  (`src/code-mode.ts`). Keeping the last cut output with the conversation and a global to
  read it by offset would end the second run.
- **Whole return types from `help`.** `tools.bb({ method: "help", args })` tells a method's
  arguments in full, but what it returns is the catalog's text, cut at 300 characters
  (`RETURN_TEXT_LIMIT` in `scripts/generate-sdk-catalog.mjs`), as in the skill's pages.
- **The slash-command menu with no machine.** Typing `/` in the composer of a bb-harness
  thread on a server with no machine says "Failed to load commands" (the commands route asks a
  machine).
- **Background work: what is left.** A script goes on in the background (README, "Background
  scripts"), and that is how a long command is run: `bash` itself still blocks its script until
  the command's shell exits or times out. Not built: parking a waiting script without its
  worker (each of the 64 holds about 14 MB while it waits), a queue past the cap, output past
  1 MiB per job, and a background script in the mode with direct tools only, which has no
  `codemode`. A process the agent leaves in the background of a command (`nohup ... &`) still
  outlives the call, and what it writes to the command's own output after the call returned is
  read by nobody and the write fails, so it needs an output of its own (`> file 2>&1`).
- **Compaction: what is left.** Compaction at rest, from the cache near the window, and on
  request are built (`src/idle-compaction.ts`, README "Compaction"). Not built:
  - A compaction asked for that a server restart cuts off is stopped and its turn is reported
    lost; it is not carried on. One at rest is carried on.
  - Do Code also leaves a thread its owner put away. bb harness leaves an archived thread.
  - bb's timeline shows one compaction notice a turn. A thread compacted at rest after a turn
    that already showed one (its own threshold compaction) stores the second
    `thread/compacted` and shows nothing new.
  - The context size shown after a compaction is an estimate until the next answer. The
    compaction a run waits for shows "Compacting context" while it runs; one at rest shows only
    its end, and a failed one shows nothing (it is logged and kept on record).
  - The record of each cached summary (what it read from the cache, what it cost, what the next
    request read) is kept in the harness file, twenty a thread, and logged; nothing in bb
    shows it.
  - bb's offer to compact a thread whose cache has run out is not made for these threads: the
    bridge does not put a cache lifetime on its token usage (`promptCacheTtlMs`).
    `src/cache-lifetimes.ts` now has the number for each model.
  - The lifetimes in `src/cache-lifetimes.ts` are a table kept by hand from the providers'
    documentation, with sources in the README. Two are assumptions, and the earlier OpenAI
    models that keep a day are listed by name, so a new model starts at five minutes until it
    is added.
  - A model whose cache lasts 20 minutes or less is never compacted at rest. Near the window
    and on request a summary is read from the cache only while it has more than ten minutes
    left, so never on a five-minute cache: pi-durable's summarizer writes those, uncached.
- **Web search: what is left.** `web_search` is built (`src/web-search.ts`). Not built: reading
  one page the agent names (a fetch tool); searching with an API key sign-in to OpenAI or
  Anthropic (only their subscriptions, as in Do Code; it would take a route per provider for its
  API's own search tool and a test of each); showing a search's cost in bb (pi-durable counts it
  in the conversation's ledger and its tokens reach bb's thread usage, but bb's usage has no
  cost). The Claude route sends a fixed Claude Code version that will need raising by hand.
- **A tool for plugins' CLI commands** (`bb <name> ...`). The `bb` tool reaches SDK methods
  only, and a plugin's CLI runs through `POST /plugins/:id/cli`, which is not one. Memory and
  MCP connectors exist in bb only as plugin CLIs, so they wait on this. Read from the 27 bundled
  plugins that register a CLI: 22 never read the working directory, 5 use it only to resolve a
  relative file path, and 9 read the calling thread or project. A tool that takes an argv and
  sends the thread and project itself would cover most of them. The file-taking commands read
  on the calling thread's host, which a server thread does not have. Until then the agent can
  run such a command with `bash` on a connected machine that has the `bb` CLI, which is how
  bb's tasks, memory, automations, secrets and browser plugins are reached. `bash` sets
  `BB_THREAD_ID` and `BB_PROJECT_ID` for it; there is no `BB_ENVIRONMENT_ID` or
  `BB_THREAD_STORAGE`, which a thread on the server does not have.
- **Secrets.** `bb secret request` needs the calling thread to have a host and a working
  directory. No design yet for a thread with neither.
- **Attaching an environment to a thread.** A thread is linked to each environment it makes,
  and `threads.experimental_environments.attach` (`bb thread env attach`) links one it did
  not make, such as a worktree another thread runs in or the project's own checkout. Many
  threads can link one environment, and bb cleans it up only when none of them is left
  (`apps/server/test/providers/bb-harness-thread-made.test.ts`, M8). bb lists the linked
  environments on the thread itself (`workEnvironmentIds`, ready ones first, then the newest),
  tells the subscribers of every linking thread when one changes, and opens a thread's
  terminal in one of them
  (`bb terminal create --thread <id> --environment <environment-id>`; a thread that links
  several must name one). The git and pull request plugins refresh them when a turn ends
  (`apps/server/test/app/thread-work-environments.test.ts`). The thread still runs in none:
  `environmentId` stays null. The Git plugin lists them under "Worktrees" in the thread context
  card and, grouped by machine, in the Info tab, each with its uncommitted lines or the state
  that stops bb reading it (a paused machine gets a Resume button and is never resumed
  otherwise), and the Diff tab shows the changes of one, picked in a selector beside the
  changes selector when there are several. Above the composer, the changed-files line adds
  the worktrees up and lists them, each opening the Diff tab on itself, and the pull request
  segment adds their pull requests up ("2 PRs · 1 failing") and lists them, a stacked one
  under its base; the card and the Info tab show the same list under "Pull requests", and
  the card's Changes row is the total. A new tab's file search and Start terminal use the
  worktree picked at the top of the new tab when there are several (Start terminal says
  which), a terminal tab opened from it is titled with the worktree's tag
  (`machine:folder/branch`) and a file tab carries it after the file's name, and a file link
  in the timeline opens in the worktree that holds its path. Not done: the sidebar's pull
  request badge and the header's Commit button do not cover them; Open in editor is not
  offered for their files; nothing attaches an environment by itself, so the project's own
  checkout a thread ran commands in is listed only once it is attached; one pull request per
  environment, and a stack is told from the branches alone (GitHub's own stacks are not
  read).
- **Machines and environments of its own.** A script can start a machine
  (`hosts.experimental_create`) and make an environment of a project on a machine
  (`environments.experimental_create`, also on a new machine in the same call). The `bb` tool
  makes the calling thread their owner, bb removes them after the thread is archived or
  deleted as it does for a thread's own environment, and the `thread_environments`
  tool lists what the thread made: its machines, and its environments with their machine and
  path (`bb-harness-thread-made.test.ts`, with stand-in providers). Not done: a
  first run against a real machine provider, asking for a machine, previewing a port.
- **Timers and schedules.** None of its own. bb's automations plugin has them, reached through
  its CLI (the item above) and perhaps its RPC through `plugins.callRpc`; neither is tried, and
  a timer waking a thread after a restart is unproven.
- **A to-do list** the person can see. bb's tasks plugin has one, reached through its CLI (the
  item above); untried.
- **Approvals.** Full access only. `bash`, `write` and `edit` are refused on a machine capped
  below full access; the plugin enforces that cap itself, where core should.
- **Fork** of a thread.
- **Pages drawn in the conversation.** bb's inline-vis plugin is expected to be enough; nobody
  has tried it with this agent.
- **Search tools.** Only `bash` and `read`; no `find`, `grep`, `glob` or `ls` of their own.
- **Remaining restart cases.** A thread in `starting` when the server goes down. A question open
  at a restart is closed and the agent is told at the first sweep after the restart; that is
  proven with a stand-in for the notice, not yet with the real ask-user-question plugin.
- **A steer in the middle of a script.** In code mode one script is one model round, so a message
  sent while a script runs is read when the whole script has ended, however long it is. Nothing
  interrupts a script for a steer, and the model cannot check for one from inside a script.
- **What a closed stretch of scripts says.** While a turn runs the rolled-up line reads the
  current script's description; once closed, several scripts read "Ran N tools" and the
  descriptions are seen only by opening it.
- **Sub-threads from direct tools.** In the mode with direct tools only there is no `bb` tool, so
  the agent cannot start a thread and is told nothing about it. A thread started for it by
  something else still reports to it.
- **Waiting for a child inside a turn.** The agent is told to end its turn or go on with other
  work; there is no tool that blocks until a child reports.
- **Mobile and desktop apps, macOS and Windows.** Only the web app on Linux has been looked at.
- **The last piece of a command's live output.** It can arrive only with the result: the row's final output is always whole, but the live deltas before it may stop one piece short.
- **Windows machines.** The tests that run a shell command on a machine use POSIX commands and are skipped on Windows (`command-store.test.ts`, the commands of `machine-tools.test.ts`, and the command tests of `bb-harness-machines`, `bb-harness-code-mode`, `bb-harness-code-mode-restart`, `bb-harness-thread-environments` and `bb-harness-thread-made`), so `bash` on a Windows machine is unproven. There it runs the command with `cmd.exe /d /s /c`, not with bash and not from a file: the command's text is in cmd.exe's arguments, a kill or a time limit stops cmd.exe itself and not what it started, and the command file is not owner-only. The sign-in files are not owner-only there either: Windows has no file mode to set.
- **Deleting a conversation.** pi-durable cannot, so a deleted thread's rows stay in the
  harness file.

## Decided against

- **A watchdog for a stuck run.** Not needed for now.
- **Waiting to compact a thread at rest while someone has it open**, as Do Code does. A thread
  is compacted when it is at rest, open or not.
- **A setting for the cache.** Every request asks for the longest cache its provider offers;
  the compaction setting does not change that.
- **Sign-ins per person.** One set per server is right: bb has no real multi-user mode.

## Open decisions

- Whether Exa's free search is the last resort by default, as built: it sends the query to a
  third party with no account.
- OpenAI's 12-hour cache costs 2.5 times the input price to write, against 1.25 times for the
  30 minutes pi-ai asks for by itself. As built, 12 hours, as the longest on offer.
- A ChatGPT subscription's cache is counted on for 30 minutes, the documented default of the
  same models through the API, though it is said to be kept much longer. Whether to count on
  more.
- Whether a search may use an API key sign-in to OpenAI or Anthropic (see web search above).
- Whether a script's SDK calls, and the threads an agent starts, are attributed to the thread
  and not to the plugin (a generic caller-thread header, about 30 core lines).
- The default tool mode: scripts only, as built, or scripts and direct calls.
- Whether deletes, access changes and plugin installs made from a script should ask first.
- Where the key that seals the sign-ins lives: a file beside them, as built, or the keychain.
- Whether API keys are checked when saved, and whether sign-out revokes at the provider.
- Which project skill folders are read: `.bb/skills` only, as built, or also `.claude/skills`
  and `.agents/skills`.
- A steer that the model had not read when the thread was stopped: kept and given to the model
  with the next message, as built, or dropped.
- Whether a message sent with "steer" in code mode should say on its bubble that it waits for the
  script.
- The machine shown as a prefix on a command row (`bee$ command`), and missing from a file
  change row.

## Run J: the experiment gate

- The plugin reads the `bbHarness` experiment in its factory and registers nothing while it is off, except one `bb.agents.configure` rule that keeps its `bb-sdk` skill out of every thread. bb loads the plugin again when the experiment's value changes.
- Open: turning the experiment off while a bb harness turn is running. Observed once in a test harness: the thread stayed shown as working through a sweep and through turning the experiment on again. Not fixed, and no test covers it.
- Open: with the experiment off, a bb harness thread shows no provider name (the name comes from the plugin's registration), and a message to it is refused with core's general words, which cannot name the experiment.
- Open: the generated `bb-sdk` skill does not meet the rules bb checks for the skills it ships (a flat `references` folder, kebab-case names, every page named in `SKILL.md`, 500 lines a page at most). It has a `full` folder, dotted names and five pages over 500 lines, the longest 1,024. `shipped-skills-quality.test.ts` exempts it by name; the generator should be changed to meet the rules and the exemption removed.
- Ships as a built-in: installed with bb and enabled, and it registers nothing until the `bbHarness` experiment is on. Its plugin id is `bb--harness`; the provider id stays `bb-harness`.
