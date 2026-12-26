---
name: automations
description: "Schedules recurring or one-shot bb work, either an agent prompt or a server-side script, on a cron schedule or at a set time. Use when something should run later, repeat, or watch for a condition, or when listing, changing, pausing, or debugging an existing automation."
---

# Automations

An automation runs one of two things when it is due:

- **script**: a stored script on the bb server. Use it when code fully decides
  the output: watchdogs, threshold alerts, health checks, API pollers.
- **agent**: a prompt, in a new thread or an existing target thread. Use it when
  the run needs reasoning: summarizing, choosing, drafting, reacting to content.

## Create

```sh
bb automation create --project <id> --name "..." [schedule flags] [mode flags]
```

- Always pass `--project`. For the Personal project use `proj_personal`;
  `bb project list` hides it unless you add `--include-personal`.
- Read [references/creation.md](references/creation.md) for schedule and mode
  flags and their defaults.
- Read [references/script-runtime.md](references/script-runtime.md) before using
  a script file, depending on injected variables or the working directory, or
  diagnosing retries, timeouts, and silent runs.

Make a script print nothing when there is nothing to report. Exit 0 with empty
output, or with `{"wakeAgent": false}` as the last non-empty line, records a
silent skipped run. Any other output is captured, and a non-zero exit or timeout
records a failure.

## Manage

```sh
bb automation list --project <id>
bb automation list --target-thread <thread-id>
bb automation show <automation-id> --project <id>
bb automation update <automation-id> --project <id> [flags]
bb automation pause|resume <automation-id> --project <id>
bb automation run <automation-id> --project <id> [--idempotency-key <key>]
bb automation runs <automation-id> --project <id> [--limit <count>] [--output <run-id>]
bb automation delete <automation-id> --project <id> --yes
```

- `list --target-thread` finds automations in any project that re-prompt that
  thread. It does not list automations the thread merely created.
- Read [references/updates.md](references/updates.md) before changing what an
  automation runs, switching its mode, or repairing a damaged record.

## Limits

- A thread that an automation created cannot create automations. Neither can a
  thread while an automation run is executing in it.
- Script automations have no environment and reject environment flags. Choose
  where they run with `--working-directory`.
- A bb harness thread has no environment, so name the machine with
  `--host <machine>` when you pass `--script-file`,
  `--new-environment worktree`, or a path to `--environment`. An environment ID
  needs no host.
