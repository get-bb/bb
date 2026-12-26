# Retention policies and cold storage

## The hourly run

It handles up to 50 thread trees per action, and skips groups with a pinned
member. Turning the plugin off stops it. bb's own sweep of idle orphans is
separate and keeps running.

## Cold storage

- `--cold-store-after` moves threads that have been archived that many days.
  Files are in `<dataDir>/plugins/bb--storage-retention/cold-storage/`.
- It skips pinned and running threads, and threads that another thread still
  names as its parent, source, or lifecycle owner. Those follow once their
  children have moved. `cold-store` refuses such a thread and names the ones
  that point at it, because deleting it would take its children too.
- `cold-list` is newest first, with `totalCount`, `totalBytes`, `movingCount`,
  `lastStoredAt`, and `hasMore`. Pass the last thread ID as `--after` for the
  next page.
- `restore` first brings back the cold-stored threads it points at, so the links
  survive, and returns `restoredThreadIds`. An archived thread counts as
  archived from the moment it is restored.
- Each file is an ordinary thread file, so `bb thread import <file>` also works.
  The next hourly run then drops it from cold storage.
- Don't turn the plugin off while a thread is moving. bb would remove that
  thread without a copy.

The plugin deletes the thread and holds the end of that delete through the
`thread.delete_finalize` hook until `threads.experimental_export` has written
the file.

## Clear files when a thread is archived

```sh
bb storage retention --delete-storage-on-archive true --save --yes
```

Off by default. It covers later archives, manual and automatic, including child
threads. It doesn't touch threads archived before.

- Conversations and attachments stay, and pinned threads are skipped.
- It waits out the 30-second undo, and for the thread to stop and its persistent
  machine to be online. Unarchiving or deleting the thread cancels it, and
  turning the switch off drops pending work.
- Pending work survives reloads. Failures are logged and retried.
- A thread without an environment needs a completed scan, which shows which
  machine holds its files.
- Each clear logs the thread ID, its archive time, and the bytes removed. Use
  that to tell a cleared archive from lost storage.

## Delete dev data when its checkout is removed

```sh
bb storage retention --delete-dev-data-on-checkout-removal true --save --yes
```

Off by default, and independent of the switch above. It removes `~/.bb-dev`
entries whose checkout is gone, including ones that already exist. The machine
checks that the checkout is missing first, stops servers running inside it, and
keeps entries whose source exists or can't be identified.

It runs after hourly and manual scans, at startup, and when a machine
reconnects. Removing an environment measures that machine again. Offline or busy
machines and failures are retried on later scans. Retention previews count
threads, not these folders.
