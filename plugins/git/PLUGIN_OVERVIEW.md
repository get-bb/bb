See each thread's git status where you work: the Diff tab, the changed-files segment above the composer, and the branch, merge base, git status, commits and uncommitted files in the Info tab.

## What you get

- The Diff tab, with uncommitted, branch, all-changes and per-commit views, Viewed marks, whitespace and file filters, and Add to chat on selected lines. `Mod+D` toggles it.
- A changed-files segment above the composer with a merge-base picker.
- For a thread that runs on the bb server and works in worktrees it made or attached: a Worktrees section in the Info tab, and in the thread's card when there are two or more, one row per worktree with its machine's state and its changed lines since the merge base (commits and uncommitted edits together); a lone worktree is one row in the card where a thread's Changes row would be, and the card adds no total. When there are several, the Diff tab has a worktree selector beside the changes selector. A paused machine is shown as Paused with a Resume button; bb never resumes it on its own. A worktree whose environment holds more git repositories than its own folder (extra folders, or a plain folder of repos) counts the uncommitted changes of those too, and the Diff tab groups its files by repository as it does for any environment. The changed-files segment above the composer adds the worktrees up (`2 worktrees · 7 files, +60 -10`, plus `· 1 paused` for a paused machine, which is listed but not counted), and each worktree listed under it (`4 files, +407 -3`, with its pull request's badge from the GitHub pull request plugin) opens the Diff tab on that worktree. A folder that two worktrees share, such as a project folder, is counted in each worktree's row and once in the total.
- Branch, merge base, ahead/behind status, commits and uncommitted files in the Info tab.
- Live updates: after the environment's files or refs change, at most once a second, the server re-reads the watched status and file lists in one host call per repo and refreshes only the views whose result changed.

## How it works

The plugin runs git in the environment's workspace on its own machine. One status read serves the Diff tab, the composer and Info. bb never wakes a sleeping machine for git status.

Use the CLI from any thread:

- `bb git status <environment-id>` prints the workspace status.
- `bb git files <environment-id> --target uncommitted` lists changed files.
- `bb git diff <environment-id> --target all` prints the diff.
- `bb git viewed mark <environment-id> --path <path>` marks a file Viewed.

On this page, Show Git changes above the composer hides or shows the changed-files segment, and Show Commit button (off by default) adds Commit to the thread header.
