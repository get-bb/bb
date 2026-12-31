# Cleanup rules and report fields

## Contents

- Thread files
- Dev instances
- Interrupted worktree cleanup
- Worktrees made outside bb
- Report fields
- Queue and background jobs

## Thread files

- `clear-thread` needs a stopped thread and an online machine. If the thread has
  no environment, a completed scan must have found its files on exactly one
  machine.
- `clear-large-files` and `clear-archived-files` work from the last scan, and
  skip pinned and running threads and any archived less than 30 seconds ago (the
  undo period). Threads are checked again before each batch.
- `remove-orphans` needs a completed scan, and removes only what matches no
  current thread.
- A thread folder that contains a bb environment, such as a worktree an agent
  added there, is kept while an unarchived or running thread uses it, or a user
  or plugin holds it. The report names them in `heldWorkspace`. Once it is free,
  cleanup deletes the environment first and then the folder; the branch stays.
  `clear-large-files` skips such folders until then.

## Dev instances

- Without `--instance`, only entries that the last scan marked missing are
  removed. The machine checks again, and skips an entry whose checkout is back
  or can't be resolved.
- `--instance <name>` removes one entry whatever its checkout state, and fails
  if the last scan didn't list it.
- An entry is running when its `daemon.lock.lock` was refreshed in the last 15
  seconds. The CLI stops it (SIGTERM, then SIGKILL after 15 seconds).
- Before removal, processes working inside a removed checkout are stopped
  (SIGKILL after 2 seconds). Other processes in a checkout that still exists are
  left alone. Windows can't stop processes.
- The instance this bb runs from (`current`) is never removed. A symlinked entry
  is removed as a link, and its target stays.
- Leftover `.bb-trash-*` folders in `~/.bb-dev` are removed too.

A missing checkout is a hint, not proof that nobody needs the data.

## Interrupted worktree cleanup

`retry-worktree-cleanup` keeps a checkout if bb cannot check it for running
programs. On Windows the check needs Windows PowerShell and a local NTFS volume.
Open folders, open files and memory-mapped files block recovery. Close the
programs using the checkout before retrying. The check also refuses reparse
points and stops after 25 seconds.

## Worktrees made outside bb

These are linked worktrees of a project's repository that no live bb environment
uses, such as ones an agent made with `git worktree add`.

Removal runs `git worktree remove`. It deletes the checkout, including ignored
files such as dependencies, build output, and local env files, and keeps the
branch. The machine checks each one first, and keeps it when it is locked, has
uncommitted or untracked changes, is detached with commits on no branch or tag,
is no longer a worktree, or is now used by bb. Running processes are not
stopped.

`--path` fails if the last scan didn't list the worktree. `--force` needs
`--path`; bulk removal never forces. It runs `git worktree remove --force`,
twice for a locked one.

## Report fields

- `disk`: total and free bytes of the volume that holds thread storage.
- `archivedLargeFiles`: what `clear-large-files` would match.
- `projectWorktrees`: bb's worktrees per project, including projects with none.
  `cleanupPendingCount` is part of that count. These come from bb's records, not
  the disk. `externalCount` and `externalBytes` count worktrees made outside bb.
- `externalWorktrees`: `projectId`, `repositoryPath`, `path`, `branch` (null
  when detached), `locked`, `changedFileCount`, `unsavedCommitCount` (commits on
  no branch or tag), `lastActivityAt`, `sizeBytes`, and linked `threads`. The
  two counts are null when git couldn't inspect it. Bare entries and missing
  directories are left out. A worktree inside thread storage also counts toward
  that thread.
- `developerStorage`: null without `~/.bb-dev`. Otherwise its path, size, and
  entries, each with `sourcePath`, `sourcePathState` (`exists`, `missing`, or
  `unknown`), `running`, `current`, and linked `threads`, including archived and
  hidden ones.

## Queue and background jobs

Cleanups run one at a time per machine, in order, and machines are independent.
Each job checks again when it starts, and something already gone counts as
handled. The queue is lost when the server stops or the plugin reloads. Scans
can run at the same time.

The commands above wait until they finish. For a long one, start it in the
background and read `maintenance` in `bb storage usage`:

```sh
bb storage cleanup --machine <host-id> --kind orphans|development|worktrees|externalWorktrees --yes
```

Its state is queued, running, completed, or failed. Run the same command again
to retry what is left.
