---
name: git
description: "Reads git status, changed files, diffs, and branches of any bb environment, including one on another machine, and marks files Viewed in the Diff tab. Use to review what another thread changed, or when a plugin needs git status. In your own checkout, plain git is simpler."
---

# Git

These commands run git in the environment's folder, on its machine. They read
the same data as the Diff tab.

```sh
bb git status <environment-id> [--merge-base-branch <branch>] [--json]
bb git branches <environment-id> [--query <text>] [--limit <n>] [--json]
bb git diff <environment-id> --target <target> [--json]
bb git files <environment-id> --target <target> [--ignore-whitespace] [--json]
bb git file <environment-id> --target <target> --path <path> --side old|new [--json]
bb git patch <environment-id> --target <target> --path <path>... [--json]
bb git viewed list|mark|unmark|clear <environment-id> --target <target> ...
```

Get the environment ID from `environment.id` in
`bb thread show <thread-id> --json`.

## Choose the target

| Target             | Shows                      | Also needs                     |
| ------------------ | -------------------------- | ------------------------------ |
| `uncommitted`      | changes not committed yet  |                                |
| `branch_committed` | commits on the branch      | `--merge-base-branch <branch>` |
| `all`              | the branch and uncommitted | `--merge-base-branch <branch>` |
| `commit`           | one commit                 | `--sha <sha>`                  |

`file` takes `--merge-base-ref <sha>` instead of `--merge-base-branch`.

A short branch name means `origin/<branch>` when the local branch only trails
it, and the local branch otherwise. Pass `refs/heads/<branch>` to force the
local one. When there is no merge base with HEAD, diff reads fail instead of
printing an empty diff.

## Read the results correctly

- `status` includes ahead and behind counts only with `--merge-base-branch`.
- File lists stop at 200 entries, tracked changes first. `fileCount` is the
  total.
- When `mergeBase.squashMergeCheckComplete` is false, the counts may include
  commits that were already squash-merged. Detection stops at 1,000 commits or 1
  second.
- `--ignore-whitespace` keeps whitespace-only files in the list, with +0 -0 and
  an empty patch.
- `branches` lists refs already in the repository and starts a background fetch,
  so a new remote branch may appear only on the next call. It fetches `origin`
  or the only remote, at most every 30 seconds; fetch other remotes yourself.

## Viewed files

Viewed is stored per environment and target, with the file's revision from
`files --json` (its git
modes and blob IDs). Any content or mode change un-views the file; staging
doesn't. `viewed mark` records the current revision unless you pass
`--revision`, and `viewed list --path` takes up to 500 paths.

## Settings

```sh
bb plugin config bb--git set showGitChanges false     # changed files above the composer (default true)
bb plugin config bb--git set showCommitButton true    # Commit in the thread header (default false)
```

## From a plugin

The `Git` service serves `status` as a state with one row per environment,
refreshed when files or refs change:

```tsx
import { useObserveKeys, useService } from "@get-bb/plugin/app";
import { Git } from "bb-plugin-bb--git/rpc-contract";

const { status } = useService(Git);
const { data } = useObserveKeys(status, [environmentId]);
```

To add a button to the Diff tab's toolbar, list `GitDiff` in `inject` and call
`ctx.bbGitDiff.actions.add({ id, component })`. The component gets
`environmentId`.

`bb plugin rpc inspect bb--git` prints every input and output schema. The
`branches` RPC never fetches; `fetchRemoteBranches` does.

The old
`bb environment status|diff|diff-files|diff-file|diff-patch|branches|diff-viewed`
commands and `bb thread show --work-status|--git-diff` still run and print their
replacement.
