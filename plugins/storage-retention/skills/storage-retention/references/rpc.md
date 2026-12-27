# Plugin RPC

Call these through the SDK's `plugins.callRpc` or `bb plugin rpc call` on
`bb--storage-retention`. `null` means Never for a policy, and "all" where noted.

## Policy

```text
state(null)
preview({archiveAfterDays, coldStoreAfterDays, deleteAfterDays, deleteStorageOnArchive, deleteDevDataOnCheckoutRemoval})
configure({same fields})
```

`coldStoreAfterDays` defaults to null and both booleans to false for older
policies.

## Cold storage

```text
coldThreads({projectId, search, limit, after})     after: null, or the last row's {storedAt, threadId}
restoreColdThread({threadId})
deleteColdThread({threadId})
```

## Reports

```text
hosts(null)
host({hostId})
scanHost({hostId})                                 returns the running scan if there is one
```

## Cleanup that waits

```text
clearThread({threadId})
clearLargeFiles({hostId})                          hostId null: every scanned online machine
clearArchivedFiles({hostId})
removeOrphans({hostId})
retryWorktreeCleanup({hostId})
removeDevInstances({hostId, names, stopRunning})   names null: every missing one
removeExternalWorktrees({hostId, paths, force})    paths null: every one from the last scan
```

- `removeDevInstances` returns `removedCount`, `removedBytes`, `skippedCount`,
  and `stoppedProcessCount`. With `stopRunning: false`, a running entry whose
  checkout exists is left and listed in `running`. Ask the user before you pass
  `true`; the CLI always does.
- `removeExternalWorktrees` returns `removedCount`, `removedBytes`, `skipped`
  (`path` and `reasons`: `notWorktree`, `locked`, `uncommittedChanges`,
  `unsavedCommits`, `inUseByBb`), and `failed` (`path`, `message`).

## Cleanup in the background

A large deletion can outlast a remote request. These return at once:

| Start                                                                  | Then read                                                            |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `startCleanup({hostId, kind})`                                         | `maintenanceJobs` (latest per kind) or `maintenance` (latest of all) |
| `startClearLargeFiles({hostId})`                                       | `largeFileCleanup`                                                   |
| `startClearArchivedFiles({hostId})`                                    | `archivedFileCleanup`                                                |
| `startRemoveExternalWorktree({hostId, path, force})`                   | `externalWorktreeRemovals`                                           |
| `startEntryCleanup({kind: "thread", threadId})`                        | `entryCleanup({id})`                                                 |
| `startEntryCleanup({kind: "development", hostId, names, stopRunning})` | `entryCleanup({id})`                                                 |

The reports are fields of `host` and `hosts`. States are `queued`, `running`,
`completed`, and `failed` with a message. Asking for the same work twice returns
the pending job.

`startRemoveExternalWorktree` checks the worktree first and returns
`{state: "skipped", reasons}` or `{state: "started"}`. Its results stay until
the server restarts.
