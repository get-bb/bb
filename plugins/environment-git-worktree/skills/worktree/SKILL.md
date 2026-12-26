---
name: worktree
description: "Manages a project's pool of warm worktrees, which are set up ahead of time so new worktree threads start without waiting, and starts worktree threads that branch several repositories. Use when worktree threads are slow to start, when changing or debugging the pool, or when a thread needs its own copy of more than one repository."
---

# Warm worktrees

```sh
bb worktree pool status [--json]
bb worktree pool set <project-id> <size> [--host <host-id>] [--json]
bb worktree pool folders <project-id> [<folder>...] [--host <host-id>] [--json]
```

`status` shows how many worktrees are ready or preparing on each checkout, the
base they sit on, how many threads took one or missed since the server started,
and the error of any that failed.

Turn a pool on only when the user asks. Each warm worktree runs the project's
`.bb-env-setup.sh` in the background, and is replaced every eight hours or when
the default branch is rewritten.

## Set the size

`size` is 0 to 4 per checkout. `0` turns the pool off and deletes its idle
worktrees.

- Without `--host` it sets the project's count, which every machine follows.
- With `--host` (an ID from `bb host list`) it sets that machine's own count,
  which wins. The size `project` makes the machine follow the project again.

In the JSON, `size` is what applies and `hostSize` is the machine's own count,
or `null` when it follows the project.

## When a thread gets one

Only a new worktree thread on the default base does. bb checks the remote's
current base first. If the warm worktree is behind, bb fast-forwards it and runs
`.bb-env-setup.sh` again, so the thread always starts on the current base. Named
bases, existing worktrees, restores, and threads that find none ready build a
fresh worktree. When the remote can't be reached, bb uses the last fetched base.

A failed warm worktree is deleted, and the pool waits ten minutes before
refilling.

## Threads that branch several repositories

A worktree thread can also branch the project's other git folders
(`bb project folder list <project-id>`):

```sh
bb thread spawn --environment-provider git-worktree \
  --environment-inputs '{"branch":{"kind":"default"},"folders":["/abs/folder"]}'
```

Each listed folder gets its own worktree on the thread's branch, from that
repository's default branch. Folders you don't list stay shared, so changes
there affect everyone. Folder `.bb-env-setup.sh` scripts run before the main
worktree's, in the order listed, and their `.bb-env-teardown.sh` scripts after
it. Removing the environment removes every worktree and the branches bb made.

To keep such worktrees warm, give the pool the same folders with
`bb worktree pool folders`; list none to stop. A warm worktree goes only to a
thread that branches exactly the same folders, so choose the set threads usually
pick. Folder paths belong to a machine: when the project is checked out on
several, pass `--host` and use that machine's paths from
`bb project folder list <project-id> --machine <host-id>`.

At handoff, a folder that is behind is fast-forwarded and set up again, then the
main worktree is. Folders that didn't move are not set up again.

## Ownership

Warm worktrees are environments held by the Worktree plugin. List them with
`bb environment list --held-by plugin:environment-git-worktree`. A thread can't
be started in one with `--environment <id>`. Deleting the project or removing
the machine removes them; disabling the plugin releases them.
