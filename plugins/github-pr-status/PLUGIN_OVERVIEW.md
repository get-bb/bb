See the GitHub pull request for each thread's branch where you already work: a badge on every sidebar row, the composer banner and the Info panel. Mark it ready, convert it back to a draft or merge it without leaving bb.

## What you get

- A badge under each sidebar thread's title with the pull request's number in its state's color, followed by a red cross when it needs action (failing checks, changes requested, conflicts, behind its base or blocked by rules) or else a yellow dot while checks run; hover it for the title and check counts. A thread that works in several worktrees shows two badges, in the order its card lists them, then `+N` for the rest with the worst of their marks; hover it to list them. Turn on Organize → Rows → Metadata. The same badge sits beside each worktree in the composer's list of a thread's worktrees.
- One rolled-up status per pull request: checks, review, conflicts, merge queue and auto-merge.
- Ready for review, Convert to draft and Merge (merge, squash or rebase).
- For a thread that runs on the bb server and works in several worktrees: one segment above the composer for all their pull requests (`2 PRs · 1 failing`, red when any fails). Clicking it expands the list inline under the composer row, as Changed files does, and the thread's card and Info tab show the same list under "Pull requests": one line per pull request with the GitHub icon marked with its checks (a check, a cross, or a dot while they run), its number in its state's color, its title, and a few words on where it stands (`2 failing`, `Ready`, `Draft`, `Merged`). The card's row for a thread with one pull request, any thread, is the same line. A pull request stacked on another one of the thread's (its base branch is the other's branch) sits under it, behind a ↳ arrow. Click a line to open it on GitHub; hover it for its branches and the worktree it belongs to. In the card, the composer's list and the Info tab each line has a menu to open it, copy its link, mark it ready or convert it to a draft, and to merge it when it is not part of a chain. Mark ready and Merge above the composer are offered when there is exactly one. A worktree counts for one pull request at most: the one of the branch checked out at its own path, as for any environment. Pull requests of other git repositories inside it (a project's extra folders, or repositories found in a plain folder) are not read, and a worktree that is a plain folder of repositories has none.
- Live updates while you watch: pending checks are re-checked every 30 seconds and other open or draft PRs every 5 minutes, in one batched GitHub request per machine, and views refresh only when something changed.

## How it works

The plugin batches GitHub reads through `gh api graphql` in the environment's workspace on its own machine, so fork and upstream remotes and that machine's `gh` login apply. bb never wakes a sleeping machine for PR status; a suspended or offline machine shows no PR until it is back.

Use the CLI from any thread:

- `bb pull-request show <environment-id>` prints the pull request.
- `bb pull-request ready|draft <environment-id>` changes draft state.
- `bb pull-request merge <environment-id> --method squash` merges it.

Turn off Show pull request above the composer on this page to hide the composer segment; the Info panel keeps its Pull request row.

## Requirements

Install the GitHub CLI and run `gh auth login` on each machine whose pull requests you want to see.
