---
kind: instruction
title: bb Guide — Thread lifecycle
summary: Command reference for retrying, stopping, archiving, clearing, compacting, and deleting threads, and stopping single background tasks.
intent: Document how agents recover and end threads.
editingNotes: Keep flags accurate against the CLI implementation. Run the json-flag-enforcement and command-output tests after changes.
---
Thread lifecycle

Lifecycle commands require an explicit thread ID or --self.

Lifecycle:

  bb thread stop [id]                      Stop work and release the agent runtime
  bb thread compact [id]                   Request compaction of an idle or errored thread's context
  bb thread clear [id]                     Clear model context for an idle or failed thread
  bb thread cancel-plan [id]               Exit the provider's active Plan mode
  bb thread clear-goal [id]                Clear the provider's Goal
    --self                                 Target current thread
  bb thread mcp-sign-in [id] --server <n>  Start OAuth sign-in for an MCP server the agent says needs it
    --scope <id>                           Registration scope from the notice, for a server name registered more than once
    --callback-url-file <path>             Finish with the address the browser ended on (- reads stdin)
    --status                               Report whether the sign-in has finished

  cancel-plan and clear-goal wait for the provider to confirm.
  `thread mcp-sign-in` prints the provider's sign-in page. When the browser
  runs on the thread's machine, sign-in finishes on its own. Otherwise the
  browser ends on a localhost page that does not load: pipe its address in
  (`pbpaste | bb thread mcp-sign-in <id> --server exa --callback-url-file -`)
  or save it to a file and pass the file's path. The command prints both
  forms with the server name and scope quoted for the shell.
  Claude Code 2.1.63 or later and Codex 0.171.0 or later support it.
  `thread compact` enqueues the same structured /compact turn used by the
  composer. Follow the thread timeline for the eventual compaction result.
  `thread clear` keeps the BB thread, environment, durable event history, and
  sticky execution settings. Its active timeline starts at one visible
  `Context cleared` boundary, and its next prompt starts a fresh provider
  conversation in the same thread. With
  `bb settings general keepHistoryAfterContextClear true`, earlier messages
  stay visible above that boundary. It is also the recovery for a send refused
  with `provider_session_unavailable` (`details.reason` foreign, ambiguous, or
  invalid: the recorded provider session belongs to another thread or has no
  usable identity).

Background tasks:

  bb thread background-tasks list [id]     List running background commands and agents
  bb thread background-tasks stop <task-id> [id]
                                           Stop one background task
    --self                                 Target current thread

  Stopping a background task leaves the thread and its other tasks running;
  `bb thread stop` ends them all. Only tasks listed as stoppable can be
  stopped (Claude Code tasks are, and so are Codex commands still running
  after their turn ends); the task's timeline row then settles as stopped.

  bb thread retry [id]                     Retry the thread's failed turn
    --self                                 Target current thread
    --turn <requestId>                     Retry this turn request id specifically; fails when it is not the thread's failed turn
    --send-at <when>                       Dispatch at an ISO 8601 timestamp or a duration from now (30s, 10m, 2h, 7d)
    --reason <text>                        Why it is being retried, shown on the queued row

  Retry re-submits the failed turn by reference: no duplicated user message in
  the timeline, and an attempt number that increments (2 is the first retry).
  What the provider is sent follows its own acceptance record — an input it
  never accepted is re-sent verbatim, while an accepted turn (already in the
  provider's conversation) is continued with a nudge rather than asked twice.
  With no --turn it retries the most recent turn, the
  one whose failure put the thread in error; --turn asserts which turn you mean
  and fails when the thread has moved on, as does retrying a thread that has not
  failed (`no_failed_turn`) or a turn that already has a retry queued
  (`retry_already_queued`). Without --send-at the retry
  is attempted now, and may still queue behind a busy thread or a plugin.
  With --send-at, an accepted turn on a thread that already has a retry
  waiting joins that retry instead of queuing another nudge: the waiting row
  moves to the new time and the response names it.
  A newer message sent to the thread overtakes a queued retry: a retry that
  would continue an accepted turn is dropped, and one carrying input the
  provider never accepted stays queued as Not sent (`waitingOn.kind`
  `superseded`) until you send or delete it.
  SDK: `threads.retry({ threadId, turnRequestId?, sendAt?, reason? })`.
  `bb thread show` (and `threads.get`, as `failedTurn`) reports the turn a
  retry would re-submit: its request id, whether the agent received it
  (`inputAccepted`), and whether a retry is already queued (`retryQueued`).
  It is null when the thread is not in error, failed while setting up its
  environment, or failed before dispatching a turn; retry refuses exactly
  then. The app's failed-turn notice above the composer (Resend or
  Continue) reads the same field.

  With the `resumeThreadsAfterRestart` general setting, a
  turn cut off because a machine's daemon came back as a new process (bb quit,
  crashed, updated, or the machine restarted) gets a retry with reason "bb
  restarted", sent a few seconds later. So does an idle thread whose
  background work, such as a background command it was waiting on, the
  restart stopped. Its queue row reads "Resume after bb restarted". The retry
  tells the agent what the restart cut: the
  command it was running and the background work it stopped, and that the
  restart, not the user, interrupted them. Turns stopped by the user, threads waiting on a question or
  approval, and archived threads are left in error. After three of these in a
  row, bb stops retrying the turn. The parent of a child that resumes hears
  about it when the child finishes, not when it was cut off. The experiment
  also puts every queued retry, including `bb thread retry` and provider-retry
  ones, at the front of the thread's queue: the thread's other queued rows wait
  behind it (as `thread-busy`) until it sends or is dropped, so messages queued
  or steered during a restart go out after the resume. A message you send
  directly, or Send now, still overtakes it.

  bb thread archive [id]                   Archive a thread (and children/hidden forks)
    --self                                 Archive current thread

  Archiving an already-archived thread keeps its original archive time and
  prints when it was archived; `--json` reports `alreadyArchived` and
  `archivedAt`. The server logs each archive and unarchive with the thread IDs
  and the caller: app, plugin, API, the agent of a thread (CLI with a
  BB_THREAD_ID and its matching BB_THREAD_TOKEN), or CLI (with any unverified
  BB_THREAD_ID).

  Archive is not a hard stop: for 30 seconds a running turn and the thread's
  terminals keep going, and unarchiving within that window leaves everything in
  place. Use `thread stop` to end a run now.

  `thread stop` preserves the thread history, metadata, environment, and future
  resume behavior. It stops active work and releases an idle agent runtime (bb
  also releases a runtime on its own after 30 idle minutes).
  The command succeeds when no runtime is loaded. Archive a finished hidden
  worker first, then stop it to release memory promptly. A stop that only
  releases an idle runtime adds no interruption: it leaves the timeline and any
  pending interaction of that thread untouched. An explicit stop wins over work
  that is still running: when the machine still runs a turn for a thread the app
  shows as idle or failed, or a turn starts while the stop is being delivered,
  the stop interrupts that turn and waits for the attempt. If the interrupt
  fails, the thread remains stopping: the stop answers `progress:
  "in-progress"` with the thread's `status`, and `bb thread stop` says the
  thread is still stopping and exits 0; check `bb thread show <id> --json`
  before treating the stop as confirmed. A stop after which the thread is still
  starting or active fails with `thread_stop_unfinished` and exits non-zero.

  bb thread unarchive [id]                 Unarchive a thread
    --self                                 Unarchive current thread

  bb thread export [id]                    Write the thread to a .jsonl.zst thread file
    --self                                 Export current thread
    -o, --output <path>                    Where to write it (default ./<id>.jsonl.zst)
  bb thread import <file>                  Bring back a deleted thread from a thread file
    --json                                 Machine-readable output (both)

  A thread file is JSONL under zstd: a header line naming the thread, title,
  project and provider, then the thread's rows, every event in sequence order,
  and its attachments. `zstdcat <file> | jq` and `rg -z` read it without bb.
  Import only recreates a deleted thread, never touches one that still exists,
  and only accepts a file whose project is on this server. A deleted thread
  can be exported until bb starts removing its rows, and imported again once
  they are gone; a recreated archived thread counts as archived from the
  moment it came back. Its links to a parent, source or lifecycle owner that
  is deleted or not on this server are dropped. To move old archived threads out of the database
  automatically, use the Storage & retention plugin's cold storage policy
  (`bb storage retention --cold-store-after 14 --save --yes`, then
  `bb storage cold-list` and `bb storage restore`).

  bb thread restore-environment [id]       Restore a destroyed environment
    --self                                 Restore current thread

  Archiving a thread retires its environment, and a managed folder is removed
  from disk once the provider's grace window passes. Sending to a thread whose
  folder is gone fails; `restore-environment` asks the environment provider
  to build it again and attaches it, leaving the conversation where it was.
  Each provider decides what that means: a worktree is re-created on the branch
  it held, a project checkout switches back to that branch, and a personal
  folder cannot be restored. It starts no turn — the thread settles back to
  idle with a live environment (check `canRestoreEnvironment` on `bb thread show
  --json`). Unarchive the thread first; the command is refused while the thread
  is archived, while its folder is still there, and when the provider does
  not restore, is gone, or its machine is gone. Uncommitted changes in the
  removed folder are not recoverable.

  bb thread delete <id>                    Delete permanently
    --yes                                  Skip confirmation

  Deleting a thread permanently deletes its sidebar children and lifecycle
  dependents recursively, including hidden and archived descendants. This also
  applies to SDK `threads.delete`; set `childThreadsConfirmed: true` to confirm
  child deletion. Provider-owned environment cleanup is asynchronous. Use
  `bb environment show <id>` to inspect teardown until the lifecycle reaches
  destroyed. Deleting thread
  storage first stops processes whose working directory is inside it,
  including dev servers in nested checkouts (macOS and Linux only).

Resume interrupted threads after a restart is available in Settings → General (default off). Toggle it with `bb settings general resumeThreadsAfterRestart true` or `false`, or through the SDK’s `system.updateGeneralSettings`. Existing experiment opt-ins are preserved.
