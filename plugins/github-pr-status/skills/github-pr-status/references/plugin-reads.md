# Reading PR status from a plugin

```ts
const status = useService(PullRequestStatus);
const { data } = useObserveKeys(status.pullRequests, [environmentId]);
```

`PullRequestStatus` is the `bb--github-pr-status` service in the plugin's
`contract.ts`. `pullRequests` is a keyed read: pass up to 200 environment IDs
and get one row per ID.

Plugins on the older SDK call the same methods by RPC name, such as
`experimental_useRpcKeyedQuery` with `method: "pullRequests"`.
`bb plugin rpc inspect bb--github-pr-status` prints the schemas of
`pullRequests`, `markReady`, `markDraft`, and `merge`.

## How fresh a row is

Call `refresh` with `{ environmentId }` to check a row on GitHub now. It
resolves once the row is current.

Otherwise:

- **CLI and RPC reads** wait for a row older than 10 seconds.
- **App reads** answer at once and refresh a stale row in the background: open
  and draft PRs after 30 seconds, merged and closed PRs after an hour, and a "no
  PR" result after 5 minutes.
- **Watched rows** poll. An open or draft PR is checked every 30 seconds while a
  check is pending, auto-merge is on, it is queued, or mergeability is unknown,
  and about every 5 minutes otherwise. Merged and closed PRs do not poll.
  Pending checks share one GitHub request per machine.
- **Opening a thread** re-checks its PR whatever the row's age. Other views ask
  when they first show and each time the page shows again.
- **After a turn** on a watched branch without a PR, the plugin looks for one.
  After a turn that ran `gh`, it checks every environment the thread runs or
  works in, watched or not.
- **Environment status and branch changes** refresh the row. A ref change reads
  the local upstream commit and fetches only when it changed.

Rows survive a restart. Environments with the same PR share its fetch and timer,
and viewers update only when the row changes.
