# Git

Owns git status, changed files, diffs and the Diff tab for bb environments. Bundled and enabled by default.

- `host.ts` runs git in the environment's workspace on its machine: status, diff, changed files, patches and branch options. Reads share one cache per workspace path.
- `server.ts` resolves environments, fills in the merge base the thread uses, serves the keyed `status` and `patches` reads, `files`, `diff`, `fileSide`, `branches`, `fetchRemoteBranches` (called when a branch picker opens) and the Viewed and merge-base mutations, and registers `bb git`. `server/invalidation.ts` turns the daemon's file and ref change events into one coalesced refresh per environment. Each refresh makes one host `snapshot` call per repo folder for the watched status and file lists, seeds the read cache with it, and invalidates only the reads whose result changed. File-list calls name the inline patches the server already holds, and the host reads only the others.
- `app.tsx` registers the Diff tab (`experimental_tab`, with a file or commit target and the `toggle-diff` command), the Info rows and sections, and the changed-files segment of the composer's thread context row. Their components live in `ui/`. For a thread that runs in no environment it also registers the Worktrees section of the thread context card and of the Info tab, and the Diff tab gets a worktree selector; `ui/worktrees.tsx` reads the thread's `workEnvironmentIds`, each one's state and uncommitted tally, and holds the Diff tab's pick.
- `contract.ts` is the public contract. Core reads it with `pluginId: "bb--git"` for the Commit dialog, the composer branch chip and `bb thread show`, the way any other plugin would.

Viewed marks live in the plugin's own database (`server/viewed.ts`). Upgrading bb hands the marks core used to store to the plugin through its KV storage, and the plugin moves them into that database on its next load.
