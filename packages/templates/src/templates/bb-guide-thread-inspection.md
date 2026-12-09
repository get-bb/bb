---
kind: instruction
title: bb Guide — Thread inspection
summary: Command reference for listing, inspecting, waiting on, and opening threads.
intent: Document how agents find threads and read their state.
editingNotes: Keep flags accurate against the CLI implementation. Run the json-flag-enforcement and command-output tests after changes.
---
Thread inspection

Read-only commands take a thread ID or --self where supported.

Listing:

  bb thread list                           List threads
    --project <id>                         Filter by project
    --environment <id>                     Filter by environment
    --machine <id-or-name>                 Filter by the machine the environment is on (alias --host)
    --parent-thread <id>                   Filter by parent thread
    --thread <id>                          Only this thread; unknown or deleted IDs are left out (repeatable, up to 200)
    --archived                             Show only archived threads
    --include-archived                     Include archived threads
    --section <id>                         Filter by section
    --unsectioned                          Show only threads outside sections
    --include-hidden                       Include hidden threads
    --limit <n> / --offset <n>             Page through the threads (default 200)
    --workspace <name>                     List threads on a connected workspace (see `bb guide machines`)

  Like `bb thread count`, the list leaves out archived threads unless you
  pass --archived, --include-archived, or --thread IDs. The table prints ID,
  Title, Project, and Status. Title uses the thread title, then the fallback
  title from the first prompt, then "-". Long titles are cut at 60
  characters. Project shows the project name; the personal project shows
  "-". Use --json for the full thread records.

  The list prints one page: 200 threads unless --limit says otherwise.
  When a page is full, the table is followed by a note on stderr
  naming the --offset of the next page; --json prints only the page
  (SDK: `threads.list({ limit, offset })`, where `limit` is required).

  bb thread search <query> [--limit <1-50>]
                                             Search threads and messages
  bb thread history <id>                   List prompt history

  bb thread count                          Count threads without listing them
    --status <status>                      Count threads in this status: pending, idle, starting, active, stopping, error
    --host <id>                            Count threads whose environment is on this machine
    --provider <id>                        Count threads running on this provider
    --project <id>                         Count threads in this project
    --parent <id|none>                     Count one thread's children, or 'none' for threads with no parent
    --by <dimension>                       Group the count by host, provider, or project
    --include-archived                     Count archived threads too
    --include-hidden                       Count hidden threads too

  Counting happens in the database, so use it instead of listing threads and
  counting rows: `bb thread list` pages a bounded window and would miscount
  (SDK: `threads.count({ status, hostId, providerId, projectId, parentThreadId, groupBy, includeArchived, includeHidden })`).
  Archived threads are counted only with --include-archived and hidden
  threads only with --include-hidden; deleted threads never are. Without
  --by the command prints one number; with --by it prints a count per group
  (threads with no host/provider/project group under "-") followed by the
  total.

Sections:

  bb thread section list
  bb thread section create <name>
  bb thread section rename <id> <name>
  bb thread section delete <id> [--yes]

Inspecting:

  bb thread context [id]                   Show recorded context usage and available breakdown (--self, --json)
  bb thread commands [id]                  List the slash commands the thread's agent has advertised (--self, --json)
  bb thread options [id]                   List the session options the agent reports, with current values (--self, --json)
    --set <option=value>                   Choose a value, applied on the thread's next turn (repeatable)
    --clear <option>                       Drop a choice that has not been applied yet (repeatable)
  bb thread env list [id]                  List the environments a thread made or attached
  bb thread env attach <environment-id> [id]
                                           Attach an environment the thread did not make
  bb thread env detach <environment-id> [id]
                                           Remove the link; the environment is left alone
    --self                                 Target current thread
    --json                                 Print the thread's links as JSON

  A thread's work environments are the ones it links besides the one it runs
  in: those it made (`made`) and those attached to it (`attached`), such as a
  worktree another thread runs in. Several threads can link the same one. bb
  cleans up an environment it manages only when no thread that is neither
  archived nor deleted runs in it or links it, after the provider's grace
  period; one made to be kept (held by the user) is never cleaned up this way.
  Attach is refused for a destroyed environment, one being removed or still
  being prepared, one a plugin holds, the environment the thread runs in, and
  for an archived thread.

  bb thread show [id]                      Show thread details and pull request status
    --self                                 Target current thread
    --workspace <name>                     Read the thread on a connected workspace; without it an ID
                                           that is not local is looked up on connected workspaces

  Shows pull request status for the attached environment branch when available.
  A thread that runs in no environment, such as one whose agent runs on the bb
  server, lists each environment it made or attached as `Work environment:`
  with that environment's pull request (`workEnvironmentIds` and
  `workEnvironments` in `--json`), ready ones first, then newest first. Pass
  any of them to `bb git status`, `bb git diff` and
  `bb terminal create --thread <id> --environment <environment-id>`.
  `Provider:` is the thread's agent provider. `Model:` and `Reasoning level:`
  are what the thread's next turn uses: the sticky choice from `bb thread
  update --model`, else the last turn's, else the project default. `--json`
  prints them with service tier and permission mode as `executionOptions`
  (`null` when no model resolves).
  An archived thread's status line names the archive time, as in `Status: idle
  (archived 11/6/2026, 4:18:02 PM)`; status alone is the run state, so check
  `thread.archivedAt` in `--json`.
  Read the thread's git status and diff with `bb git status|diff
  <environment-id>`; `--json` prints the environment ID as `environment.id`.
  The deprecated `--work-status`, `--git-diff`, `--diff-target`, `--diff-sha`
  and `--diff-merge-base` flags still run and print the `bb git` command that
  replaces them.

  `thread context` reads the latest stored context measurement without starting
  a provider request; `--json` prints `{ usage: ... }` (`null` when unavailable).
  Claude Code includes an estimated breakdown when available; other providers
  report totals. When the provider reports the session's cumulative cost,
  `usage.cost` is `{ amount, currency }`. With the `compactExpiredCache`
  experiment on, `usage.compactionOfferAt` is when the provider's prompt cache
  for this context expires (Claude Code and Pi report cache lifetimes); after
  it, `bb thread tell --compact-first` avoids re-reading the context uncached.

  `thread commands` lists the slash commands advertised for the current
  session; ACP agents and Claude Code report these live, so the list is empty
  until the agent sends one. `bb project commands` also lists Claude Code's
  commands before a thread starts. `thread options --set` takes `true` or `false` for an on/off
  option; `bb provider models <provider>` lists the options a model declares.

  bb thread log [id]                       Show thread event log
    --self                                 Target current thread
    --format <format>                      Output format: json, minimal, verbose
    --limit <count>                        Max entries: events for json (oldest first, default 100);
                                           user-message turns for minimal/verbose (newest first, default 20, max 100)
    --after-seq <seq>                      Paginate after sequence number (json only)
    --all                                  Print the whole thread, paging through every entry
    --message <seq>                        Print one message
    --context <count>                      With --message, also print this many messages around it (max 20)

  Human formats end with a notice when older history was omitted; --json warns
  on stderr when more events exist beyond the printed page. Human-format --all
  walks a consistent history snapshot and joins paginated group contents.
  Appends stay outside that walk; rerun the command if a history edit invalidates it.

  bb thread output [id]                    Get the final output of a thread
    --self                                 Target current thread

  bb thread wait <id>                      Wait for a thread status or event (defaults to --status idle)
    --status <status>                      Wait for this status
    --event <type>                         Wait for this event type
    --timeout <duration>                   Seconds, or a duration with a unit: 90s, 20m, 4h (default: 1200s / 20 min)

  Exit codes: 2 on timeout, 3 on invalid arguments, 4 when waiting for idle on
  a thread in error with nothing queued to recover it. A failed thread whose
  retry is queued to send by itself is still waited on.

  To follow a child thread, block on `bb thread wait <id>` rather than polling.
  `bb thread show`, `bb thread list --json`, `thread commands` and `thread
  options` read stored state and do not build the thread's timeline, so they
  stay cheap on long threads; `bb thread log` builds timeline pages.

Opening threads and files in the app:

  In chat, reference a thread as @thread:thr_abc123, substituting its actual ID.
  BB renders the correct project-aware link; do not construct thread URLs manually.
  (Pasting a bb thread URL into the app composer converts it to the same mention;
  CLI prompts are not converted, so use @thread:<id>.)
  Reference one message as @thread:thr_abc123#msg=42, taking the number from
  sourceSeq in `bb thread search --json`. Read it, or a copied message link
  (…/threads/thr_abc123#msg=42), with `bb thread log thr_abc123 --message 42`.

  bb thread open <path>                    Open a file in the current BB thread panel
  bb thread open <thread-id> [path]        Open a thread, optionally with a panel file
    --line <number>                        Line number to focus
    --split <placement>                    right, down, left, top, or replace (default)
  bb thread pane <action> [thread-id]      Maximize, restore, toggle, spotlight, or clear spotlight

  Inside a BB thread, BB_THREAD_ID selects the current thread automatically and
  the thread ID argument is omitted for file-only opens. Outside a BB thread,
  pass the thread ID as the first argument. A thread already open in a pane is focused instead of
  duplicated. Edge placement creates panes through the eighth pane; at eight
  panes, it replaces the focused pane.
  Pane actions broadcast to connected BB app windows and affect the matching
  already-open pane without changing its split tree, and report how many
  clients received the action (SDK: `threads.paneAction({ threadId, action })`).
  Spotlight focuses that
  pane and dims the others; clear-spotlight focuses it and removes split dimming.
  The app command `pane.maximize.toggle` (default `Mod+Shift+E`) maximizes or
  restores the focused split pane and can be rebound with `bb settings keyboard set`.
  Paths can be thread-relative folder paths or absolute paths. Absolute
  paths inside the target thread's folder open as folder files, absolute
  paths under BB_THREAD_STORAGE open as thread-storage files for the current
  thread, and any other absolute path opens from the thread's host, the same
  way a file link in chat does. Use this for Markdown or HTML artifacts you
  create for the user so they open in the BB IDE.

Persisted panel tabs:

  bb thread tabs show <thread-id>
  bb thread tabs set <thread-id> --expected-revision <n> --tabs-json '<json>'

Core Info uses plugin id `bb--core` and tab id `info`; Diff belongs to the Git plugin, plugin id `bb--git` and tab id `diff`. Legacy `thread-info`, `git-diff`, `core` `info` and `core` `diff` entries convert automatically without changing their order.

Pinned plugin tabs use `{ "id": "plugin-fixed:<plugin-id>:<tab-id>", "kind": "plugin-fixed", "pluginId": "<plugin-id>", "tabId": "<tab-id>" }`.
The id encodes each plugin/tab id with percent escapes. The app shows registered,
visible tabs and retains saved identities while plugins are hidden or disabled.
The SDK uses `threads.tabs.get({ threadId })` and
`threads.tabs.update({ threadId, expectedRevision, tabs })` for the same state.
Selection stays local to each client. Plugin authors can find registration and
navigation details in the Plugin Guide's Thread side-panel tabs surface.

### Page through the Custom sidebar

In Settings → Experiments, Sidebar pagination is on for early adopters unless
they switch it off. It applies to Custom with default sorting and grouping on
desktop and mobile. To opt in independently, run
`bb settings experiment sidebarPagination on`; use `off` to opt out.
The SDK equivalent is `system.updateExperiments({ sidebarPagination: true })`.

Use `bb thread sidebar-page --json` to read the first 50 unpinned active
thread trees in sidebar order. Pass `--cursor <nextCursor>` for the next page
until the result's `nextCursor` is null. Use `--limit <n>` to set the page
size (default 50, max 100). Use `--section <id>` or `--unsectioned` to
restrict the list, and keep the same filter across pages. The limit counts
roots; visible children are returned with their parent. The app plugin hook
`experimental_useSidebarThreads({ experimental_paginateActive: true, limit: 25 })`
can set the size of the initial and subsequent active pages.
