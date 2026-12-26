---
name: github-pr-status
description: "Shows a bb environment's GitHub pull request, and marks it ready or draft or merges it. Use to check or act on a thread's PR."
---

# GitHub PR status

```sh
bb pull-request show <environment-id> [--json]
bb pull-request ready <environment-id> [--json]
bb pull-request draft <environment-id> [--json]
bb pull-request merge <environment-id> [--method merge|squash|rebase] [--json]
```

The plugin finds the PR of the environment's current branch with `gh`, in the
environment's folder on its machine. That machine needs `gh` installed and
signed in, and its forks and remotes apply.

- `show --json` prints `{ "outcome": "available", "pullRequest" }`,
  `{ "outcome": "absent" }`, or `{ "outcome": "unavailable", "message" }`.
  `unavailable` is not the same as having no PR.
- `ready` needs a draft PR, `draft` an open one, and `merge` an open one that
  GitHub reports as mergeable. Each reads the PR again first and says why it
  can't go on.
- Merge only when the user asked for it.
- bb never wakes a machine for PR work. While it is suspended or offline, `show`
  reports the last PR bb saw, or `unavailable`, and the actions fail and name
  the machine.

`bb plugin config bb--github-pr-status set showPullRequest false` hides the pull
request above the composer. The Info tab's row stays.

Read [references/plugin-reads.md](references/plugin-reads.md) when a plugin
needs PR status, or when a PR shown in bb looks out of date.
