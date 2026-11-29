---
kind: instruction
title: bb Guide — Environments
summary: Command reference for environment setup, inspection, commits, and merges.
intent: Provide complete environment command documentation for agents.
editingNotes: Keep flags accurate against the CLI implementation.
---
Environment commands

Environments determine where threads run. Multiple threads can share an environment
(e.g., a coding thread and a review thread in the same worktree).
The first-party choices are Project checkout (the project's existing directory),
Worktree (a fresh Git worktree), and Personal workspace (a projectless workspace).

New Worktree branches start at the selected base without an upstream, regardless
of Git's branch.autoSetupMerge setting. Publish with `git push -u origin HEAD`
to track the task's remote branch. Existing branches keep their upstream.

Making your repo work with bb:

  If the default environment plugin is disabled or missing, creation fails
  before inserting a thread. Enable the plugin or explicitly choose another
  environment; BB does not silently replace an isolated worktree with a checkout.
  Host-dependent preflight checks require the selected machine to be connected.

  Commit a .bb-env-setup.sh script at the repo root when new bb worktrees need
  repo-specific setup. After bb creates a new managed worktree environment, it
  looks for .bb-env-setup.sh inside that new workspace. If the file is absent,
  provisioning continues with no error.

  The script must be tracked by git. A fresh worktree only checks out tracked
  files, so an untracked .bb-env-setup.sh in your source checkout will not be
  present and will not run.

  BB runs the hook as `env bash .bb-env-setup.sh` with cwd set to the new
  workspace. On Windows it runs the script with the bash that Git for Windows
  installs, so the same script works there; without Git for Windows the hook
  fails with a message naming it. The hook
  inherits the host daemon's sanitized environment: NODE_ENV and every BB_*
  variable are removed, and bb does not inject BB_PROJECT_ID, BB_ENVIRONMENT_ID,
  or BB_SOURCE_PATH.

  When an environment also creates folder worktrees of the project's other
  repositories, each new folder worktree runs its own .bb-env-setup.sh first,
  in order, then the main workspace's runs; teardown runs in the main
  workspace first, then in each folder in reverse. Setup runs only for new
  contents: when a thread takes a warm worktree, a folder worktree that had to
  be moved to its repository's newer default branch runs its setup again,
  then the main workspace's; untouched folders do not.

  Hooks run only in paths bb created and owns, such as new worktrees and
  checkouts bb cloned; attached project checkouts and personal workspaces never
  run hooks. A server restart does not interrupt a running hook, but a daemon
  restart leaves its outcome unknown.

  A non-zero exit, timeout (15 minutes), signal, or cancellation fails provisioning and bb
  removes the new worktree after confirming the script has stopped. An unknown
  hook outcome blocks automatic cleanup and requires inspection before recovery.
  Keep optional setup steps non-fatal inside the
  script if the environment should still open. Provisioning progress reports
  "Running .bb-env-setup.sh" and then ".bb-env-setup.sh finished",
  ".bb-env-setup.sh failed", or ".bb-env-setup.sh cancelled".

  Commit a .bb-env-teardown.sh script at the repo root when setup creates
  resources outside the managed worktree. BB runs the hook as
  `env bash .bb-env-teardown.sh` from the worktree before it removes the
  worktree. The hook receives the same sanitized environment as the setup
  hook, and stdin is closed.

  Teardown has a separate 15-minute timeout. A non-zero exit, timeout, or
  signal reports failure in the destroy transcript, but bb still removes the
  worktree once the script has stopped. An unreachable daemon leaves cleanup
  pending for retry; a hook whose outcome is unknown blocks cleanup with an
  explicit error.

  New worktrees do not contain untracked files such as .env.local. To copy
  them from the source checkout, commit a .worktreeinclude file at the repo
  root. It uses gitignore syntax: one pattern per line, # for comments, ! to
  negate an earlier pattern. bb copies each untracked file in the source
  checkout that matches a pattern:

    .env
    .env.*
    !.env.example
    certs/

  bb copies files only. It follows no symlinks, and it replaces nothing that
  the worktree already has. The copy runs after `git worktree add` and before
  .bb-env-setup.sh, so the setup script can read the copied files. A pattern
  that matches nothing, or a file bb cannot read, is reported in the
  provisioning transcript and does not fail provisioning.

  Large directories such as node_modules are copied file by file. Install
  dependencies in .bb-env-setup.sh instead of listing them here.

  For files that customize agent instructions and skills (AGENTS.md,
  .bb/AGENTS.md, .bb/skills/), run `bb guide agent-configuration`.

  bb environment providers                List registered environment providers in picker order:
                                          Project checkout, Worktree, then other installed providers
                                          by display name; includes id, name, the `requires` facts (host,
                                          projectCheckout, gitCheckout, gitRemote, projectless), and whether
                                          it takes --environment-inputs (--json prints the JSON Schema,
                                          description, icon, and availability)
    --project <id>                        Filter by structural eligibility for this project
    --machine <id-or-name>               Scope structural eligibility to this machine
    --host <id-or-name>                  Alias for --machine

  With --project, providers whose requirements are unmet on every persistent
  machine are omitted, and `--json` reports each provider's
  `machineAvailability` per machine. Add --machine to print that machine's
  availability: `available`, `setup-required`, `unavailable` with the plugin's
  reason, or `unknown` while the background check has not answered. Listing
  never waits on a machine; results can be up to ten minutes old, and thread
  creation checks the selected provider and machine afresh.
  bb environment create                   Create an environment before any thread. You hold it:
                                          it is never retired for having no threads, threads can
                                          join it with `bb thread spawn --environment <id>`, and it
                                          stays until `bb environment delete`. Setup runs as for a
                                          thread; follow it with `bb environment show <id>`
    --project <id>                        Project to create it in (required)
    --machine <id-or-name>               Machine; defaults to the project's default checkout machine
    --host <id-or-name>                  Alias for --machine
    --provider <id>                       Environment provider; defaults to worktree (personal
                                          workspace for the personal project). Providers written for
                                          the version-1 contract are refused: they need a thread
    --inputs <json>                       Provider inputs (requires --provider); omitted means {},
                                          so the provider's defaults apply
    --name <name>                         Display name; a worktree branch is <prefix><name-slug>-<id>
  bb environment list                     List environments that are not destroyed; a held
                                          environment shows "held by user" or "held by plugin:<id>"
    --project <id>                        Only environments in this project
    --provider <id>                       Only environments this environment provider produced
    --host <id-or-name>                   Only environments on this machine
    --instance-key <key>                  Only the environment its provider named with
                                          this instance key (with --provider, the one
                                          row that provider's launch produced)
    --held-by <holder>                    Only environments with this holder: user or
                                          plugin:<plugin-id>. A plugin-held environment
                                          (such as a warm worktree) refuses joining threads
    --status <status>                     Only environments in this status: provisioning,
                                          ready, error, destroyed (the only way to see
                                          destroyed rows)
    --limit <n> / --offset <n>            Page through the rows, oldest first (default 200;
                                          a full page notes the next --offset on stderr)
  bb environment delete <id>              Request provider cleanup; refused while threads are
                                          live or stopping. The command returns with cleanup
                                          requested; lifecycle becomes destroyed only after
                                          provider removal completes. Unarchiving one of its
                                          threads before removal starts cancels the request
  bb environment cleanup <id>             Remove an unused provider-managed environment now
    --recover                             After inspection, acknowledge interrupted hooks and
                                          retry failed cleanup (Linux and macOS same-user process guard)
    --ignore-unreadable <pids>            With --recover: acknowledge unreadable same-user pids
                                          the refusal named, as <pid>[@<start time>][,...]
    --ignore-unreadable-outside-daemon-cgroup
                                          With --recover: treat unreadable processes outside the
                                          host daemon's cgroup as outside the workspace (Linux)
  bb environment show <id>                Show environment details (path, branch, status, lifecycle, retirement deadline and teardown attempts)
  bb environment repos <id>               List the git repositories of a ready environment:
                                          its main folder, its extra folders, and repos found
                                          up to two levels inside a folder that is not a repo

  bb environment paths <id>               Search workspace paths
    --query <query>                       Fuzzy path query
    --limit <count>                       Maximum results
    --files                               Include only files unless combined with --directories
    --directories                         Include only directories unless combined with --files

  bb environment update <id>              Update environment metadata
    --merge-base-branch <branch>          Set merge-base branch override
    --clear-merge-base-branch             Clear merge-base override
    --name <name>                         Set display name
    --clear-name                          Clear display name

  bb environment commit <id>              Create a commit in the environment

  bb environment archive-threads <id>     Archive all threads in an environment

  After the last live thread is archived, the environment provider's policy
  sets a retirement deadline; checkout environments never retire. A worktree
  waits five minutes and then tears down: it runs .bb-env-teardown.sh, stops
  every process whose working directory is inside the worktree (the agent
  process, background jobs it left behind, and also shells, editors, or
  servers you started there yourself), removes the worktree, and records the
  environment as destroyed. It deletes the branch bb created only when no
  other worktree has it checked out and every commit is on a remote, a tag, or
  its base, or squash-merged into its base; otherwise the branch is kept.
  Branches you created yourself are never deleted. Unarchiving a thread inside
  the grace window cancels the teardown. Move your own shells out of the
  worktree first if you want to keep them. Deleting the last thread, or an
  explicit environment or project deletion, skips the grace (including a
  never-retire policy). Failed teardown retries after 1, 2, 4, and 8 minutes, then stops after
  five failed attempts with a "Needs recovery" message and
  `lifecycle.teardown.needsRecovery` set to true;
  `bb environment show <id>` reports the lifecycle phase, deadline, teardown
  attempt, and failure message.

  `bb environment cleanup <id> [--json]` overrides retention and retry backoff
  to remove an unused provider-managed environment early. It is not a routine
  end-of-task step. It rejects live threads and unmanaged environments,
  succeeds if already removed, and completes asynchronously. It cannot bypass
  "Needs recovery": it fails with `environment_needs_recovery` (HTTP 409), and
  `bb environment list` includes the failure message.

  `bb environment cleanup <id> --recover [--json]` is an explicit acknowledgement
  after inspecting a failed environment. It marks interrupted hooks finished,
  resets the retry budget, and retries removal; it exits non-zero
  (`environment_teardown_failed`) when that removal fails again. It also handles interrupted
  setup without a recorded hook operation. A teardown hook that never started
  still runs. A daemon reboot alone never proves a detached hook has stopped.

  Recovery requires a Linux or macOS host. It refuses while a setup/hook is
  still active, while any process owned by the daemon UID has its cwd or a
  mapped file path under the workspace, or while any such process cannot be
  inspected. Linux reads `/proc`; macOS uses `lsof` and refuses recovery if
  `lsof` is missing or fails. On macOS, an uninspectable setuid process that
  runs under another effective UID, such as the `login` process behind each
  terminal tab, counts as another user's process. The guard compares paths,
  including deleted paths, rather than shared inode identity. It does not kill
  processes. Processes owned by other users require separate inspection before
  recovery. Stop or move your own workspace users first. Windows hosts and
  unavailable daemons refuse recovery.

  On Linux some same-user processes are never readable, such as `systemd --user`
  and `(sd-pam)`, because they are not dumpable and the daemon lacks
  `CAP_SYS_PTRACE`. The refusal names each one with its command name, command
  line, cgroup and start time, and prints the acknowledgement to pass:
  `bb environment cleanup <id> --recover --ignore-unreadable 1042@4731,1046@4735`.
  A pid with `@<start time>` is accepted only while that start time still
  matches the inspection; a bare pid is accepted as the inspection reports it.
  Only the named pids are accepted. Any other unreadable process, and a named
  pid that is not currently unreadable, still refuses. The acknowledgement is
  recorded on the interrupted setup hook's operation and in the server log.
  `--ignore-unreadable-outside-daemon-cgroup` is an opt-in, off by default:
  it treats an unreadable process as outside the workspace when its cgroup is
  neither the host daemon's cgroup nor a descendant. A process moved into
  another cgroup can slip past it; prefer naming pids. Both options need
  `--recover`.
  Existing cleanup callers can use the additive `recover` option on
  `sdk.environments.experimental_cleanup({ environmentId, recover: true })`;
  `ignoreUnreadable: ["1042@4731"]` and
  `unreadableOutsideDaemonCgroup: true` carry the two acknowledgements.
  Inspect `bb environment show <id>` after recovery to confirm removal.

  Pull requests moved to the bundled GitHub PR Status plugin:
  `bb pull-request show|ready|draft|merge <environment-id>`. See its
  github-pr-status skill.

  Git status, branches, diffs and Viewed marks moved to the bundled Git
  plugin: `bb git status|branches|diff|files|file|patch|viewed
  <environment-id>`. See its git skill. The old `bb environment status`,
  `branches`, `diff`, `diff-files`, `diff-file`, `diff-patch` and
  `diff-viewed` commands still run and print the command that replaced them.

Every inspection command accepts an arbitrary environment ID and supports
`--json`.

Host commands share executable discovery across the daemon, server, desktop,
providers, and plugins. Service launches include native `~/.local/bin` installs
and mise/asdf shims. If a command disappears or exits 127, the next launch
refreshes discovery. A replaced Node executable is recovered when a compatible
runtime is available; commands with possible side effects are not retried
automatically.
