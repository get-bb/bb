---
name: provider-retry
description: "Explains and controls bb's automatic retries of failed Codex and Claude Code turns after overloads, server or connection errors, and subscription limits. Use when a turn failed or is waiting to retry, when asked why it did or didn't retry, or before retrying a failed thread by hand."
---

# Provider retry

```sh
bb provider-retry explain [thread-id] [--json]   # the last decision, and why
bb provider-retry status [thread-id] [--json]    # retries still pending
bb provider-retry retry <thread-id> [--json]     # send the pending retry now
bb provider-retry cancel <thread-id> [--json]    # delete the pending retry
```

`status` covers the current thread, or every thread outside one. `explain` is
history and survives restarts, so use `status` for what is still to come.
Decisions made before the plugin recorded them are missing.

Before retrying by hand, read the failed turn and check `status`, so you don't
duplicate a queued retry. For a turn with nothing pending, use the core
`bb thread retry`.

## What is retried

| Failure                                                                                  | When                                                                              |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Provider overloaded                                                                      | After a short delay, doubling each time                                           |
| HTTP 500, 502, 503, 504, an internal error, a dropped connection, or an unreachable pool | After about a minute, doubling each time                                          |
| Subscription limit with a known reset time                                               | Shortly after the reset, spread out so threads on one account don't wake together |

Not retried: credit and spend limits, authentication failures, limits with no
known reset, and other providers' turns. A turn gets at most four automatic
retries. Earlier output or tool activity doesn't prevent one.

A limit whose reset is too far away is skipped. The default is 6 hours:
`bb plugin config provider-retry set maximumWait "24 hours"` (or `"6 hours"`,
`"No limit"`).

On Account Pooler routes the time comes from the pool's earliest usable account
for that model, including parent pools, so a plain 429 can still be retried.

## How it behaves

- A pending retry is an ordinary queued message with its reason and time, and
  survives a restart. The plugin never blocks a send.
- bb continues input the provider accepted and re-sends input it never accepted.
  A thread keeps one pending retry for accepted input: another failure moves it
  to the new time. Input never accepted keeps its own row.
- Provider retry owns failed turns that Automations and Workflows sent, too.
  They wait up to a minute for its decision and re-run the work only when no
  retry is queued or ran. Automations records the skipped quick retry; Workflows
  keeps waiting on the same worker. A retry that core queues after a restart
  counts the same.
- A plugin that re-runs failed work should wait the same way, through the
  `decision.get` RPC. It takes `{ threadId }` and returns what `explain` shows,
  or null.
