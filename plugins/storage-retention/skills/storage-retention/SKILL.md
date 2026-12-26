---
name: storage-retention
description: "Reports what uses disk space on bb machines, cleans up thread files, dev instances, and leftover worktrees, and sets policies that archive, cold-store, or delete old threads. Use when a machine is low on disk, when asked to free space or find large files, or to change how long threads are kept or restore one from cold storage."
---

# Storage & retention

Off by default. Turn it on with `bb plugin enable bb--storage-retention`. Every
command prints JSON.

Cleanup and retention delete things for good. Report what you found first, and
pass `--yes`, `--save`, or `--force` only for what the user agreed to.

## Free up space

1. Scan, then read the report. Scans run in the background, so run `usage` again
   until it is complete. Reading never starts a scan.

   ```sh
   bb storage usage --machine <host-id> --rescan
   bb storage usage --machine <host-id>
   ```

   Without `--machine` they cover every online machine.

2. Tell the user what is large, and pick the narrowest cleanup:

   | To remove                                     | Command                                                          |
   | --------------------------------------------- | ---------------------------------------------------------------- |
   | One stopped thread's files                    | `bb storage clear-thread --thread <id> --yes`                    |
   | Files of 10 MB or more from archived threads  | `bb storage clear-large-files [--machine <host-id>] --yes`       |
   | All files of archived threads                 | `bb storage clear-archived-files --machine <host-id> --yes`      |
   | Storage of threads that no longer exist       | `bb storage remove-orphans --machine <host-id> --yes`            |
   | `~/.bb-dev` data whose checkout is gone       | `bb storage remove-dev-instances --machine <host-id> --yes`      |
   | One `~/.bb-dev` entry, even with its checkout | add `--instance <name>`                                          |
   | Clean worktrees made outside bb               | `bb storage remove-external-worktrees --machine <host-id> --yes` |
   | One such worktree                             | add `--path <path>`                                              |
   | bb worktrees whose cleanup failed             | `bb storage retry-worktree-cleanup --machine <host-id>`          |

3. Scan again to see the result. Reports are snapshots.

Clearing files keeps conversations and uploaded attachments. It also stops
processes running inside the removed folders, such as dev servers.

`--force` with `--path` removes a worktree that was kept for a reason: it
discards uncommitted changes and can lose detached commits. List what will be
lost, and ask about that worktree specifically.

## Set how long threads are kept

All three policies start as Never and apply to every project:

```sh
bb storage retention                                                # current policy
bb storage retention --archive-after 30 --delete-after 90           # preview only
bb storage retention --archive-after 30 --delete-after 90 --save --yes
bb storage retention --cold-store-after 14 --save --yes
bb storage retention --archive-after never --delete-after never --save --yes
```

- Always preview, and tell the user the counts before saving. They are the
  threads that match now, not a promise.
- Days are whole numbers from 1 to 3650, or `never`. What you leave out stays as
  it is.
- Archiving can remove a worktree along with its uncommitted changes. Deleting
  removes the history and files.
- Pinned threads are always skipped. Pin a thread that must stay, such as the
  target of an automation.

## Cold storage

Cold storage moves an archived thread out of bb into one `.jsonl.zst` file, and
can bring it back:

```sh
bb storage cold-store --thread <id> --yes
bb storage cold-list [--search "flaky test"] [--limit 20] [--after <last-thread-id>]
bb storage restore --thread <id>
bb storage cold-delete --thread <id> --yes
```

## Read when needed

- [references/retention.md](references/retention.md): what the hourly run does
  and skips, cold storage rules, and the two automatic cleanup switches.
- [references/cleanup.md](references/cleanup.md): why something was skipped or
  kept, what the report fields mean, and how cleanup jobs queue.
- [references/rpc.md](references/rpc.md): call the plugin from code or another
  plugin.
