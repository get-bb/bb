---
name: github-pr-status
description: "Inspect an environment's GitHub pull request, mark it ready or draft, or merge it from the bb CLI; read PR status from another plugin."
---

# GitHub PR Status

The plugin finds the pull request for an environment's current branch by
running `gh` in the environment's folder on its machine, so forks, upstream
remotes and the machine's own `gh` login apply. The sidebar row badge (the
number in its state's color, shown when Organize → Rows → Metadata are on), the composer banner, the Info panel and plugin-built
sidebars read their PR status from it. Pending checks re-check about every 30
seconds in one batched GitHub request per machine.

```sh
bb pull-request show <environment-id> [--json]
bb pull-request ready <environment-id> [--json]
bb pull-request draft <environment-id> [--json]
bb pull-request merge <environment-id> [--method merge|squash|rebase] [--json]
```

- `show` prints the PR number, state, branch, attention, checks, review and
  mergeability. `--json` prints `{ "outcome": "available", "pullRequest" }`,
  `{ "outcome": "absent" }` or `{ "outcome": "unavailable", "message" }`.
- `ready` needs a draft PR, `draft` needs an open PR and `merge` needs an open
  PR GitHub reports as mergeable. Each re-reads the PR first and fails with
  the reason otherwise.
- bb never wakes a machine for PR work. When the environment's machine is
  suspended or offline, `show` reports the last pull request bb saw for
  the environment, or `unavailable` when it has none, and the actions fail
  with a message naming the machine.
- `gh` must be installed and logged in on that machine.

The `showPullRequest` setting (default true) shows the pull request segment
above the composer. Turn it off with
`bb plugin config bb--github-pr-status set showPullRequest false`; the Info
panel's Pull request row stays.

Other plugins read the same data through RPC. `pullRequests` is a keyed read:
pass up to 200 environment ids and get one row per id. While a client watches
a row, the plugin re-checks an open or draft PR every 30 seconds while any check is pending,
auto-merge is on, the PR is queued or mergeability is unknown, and about every 5 minutes for other open or draft PRs. Merged and closed PRs do not poll. After a turn on a watched branch without a PR it looks for one. After a turn that ran `gh` it checks every environment the thread runs or works in, watched or not, so a PR the turn created is known before any view opens. Environment status and branch changes refresh; ref changes read the local upstream OID and fetch only when it changes. App reads answer at once from what the plugin has and refresh a stale row in the background: open and draft PRs after 30 seconds, merged and closed PRs after an hour, a "no PR" result after 5 minutes. Opening a thread, including by loading the page on it, re-checks its PR on GitHub through `refresh`, whatever the row's age; other views ask again when they first show and each time the page shows again. CLI and RPC reads wait for a row older than 10 seconds. Call `refresh` with `{ environmentId }` to re-check a row on GitHub now; it resolves once the row is current. Saved rows survive a restart. Environments sharing a PR share its fetch and timer, and viewers refresh only when the row changes.

```ts
const status = useService(PullRequestStatus);
const { data } = useObserveKeys(status.pullRequests, [environmentId]);
```

`PullRequestStatus` is the `bb--github-pr-status` service from the plugin's
`contract.ts`. Plugins on the older SDK keep calling the same methods by their
RPC names, such as `experimental_useRpcKeyedQuery` with `method: "pullRequests"`.

`bb plugin rpc inspect bb--github-pr-status` prints the input and output schemas
for `pullRequests`, `markReady`, `markDraft` and `merge`.
