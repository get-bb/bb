---
kind: instruction
title: bb Guide — Agent Configuration
summary: User and folder files that customize agent instructions and skills.
intent: Document the user and folder files that shape agent behavior for threads.
editingNotes: Keep accurate against the server's agent-instructions reader and skill loader.
---
Agent configuration

bb reads agent configuration from the app data dir and from a project's .bb/
directory. These files shape how agents behave in provider-backed threads.

User instructions (<dataDir>/AGENTS.md):

  Add an AGENTS.md file to the bb data dir (usually ~/.bb/AGENTS.md) to give
  every provider-backed thread across all projects default user-level
  instructions. bb reads <dataDir>/AGENTS.md and appends its contents to the
  thread system prompt for all providers when a provider session starts.

Folder instructions (.bb/AGENTS.md):

  Add a .bb/AGENTS.md file to a folder to give every thread that runs there
  repo-specific instructions. bb reads <folder>/.bb/AGENTS.md and appends its
  contents to the thread system prompt for all providers, after any
  <dataDir>/AGENTS.md instructions, when a provider session starts. Track it with
  git so fresh managed worktrees include it.

Optional folder context:

  Choose any of these sources under Folder context in project settings. The list
  starts empty and applies to new sessions on every machine.

    AGENTS.md       Instructions from each additional folder.
    .bb/AGENTS.md   bb instructions from each additional folder.
    DESIGN.md       Design guidance from the main and additional folders.
    .bb/skills      Skills from each additional folder.
    .agents/skills  Skills from each additional folder.

  Replace the list or clear it:

    bb project update <id> --folder-context-sources AGENTS.md DESIGN.md .bb/skills
    bb project update <id> --clear-folder-context-sources

  bb uses each folder's active worktree when present. Folders without Git
  work too. Each instruction block names its file and the folder it applies to.
  bb skips empty files and does not search parent or child folders for instructions.

  Providers still discover their own instruction files. Codex reads a
  repo-root AGENTS.md. Claude Code 2.1.277 and later also reads AGENTS.md when
  no project or ancestor CLAUDE.md or CLAUDE.local.md takes precedence. Older
  Claude Code versions and sessions without its built-in AGENTS.md support
  still require CLAUDE.md.

Skills (.bb/skills/):

  A skill is a reusable instruction file that bb injects into a thread and
  exposes to the agent as a slash command. Place project skills under
  .bb/skills/<name>/SKILL.md in a folder. Each SKILL.md has YAML frontmatter
  with `name` (lowercase, hyphenated, matching the directory) and `description`,
  followed by the instruction body.

  bb resolves skills in increasing precedence:

    plugin     Skills from enabled plugins, including the bundled BB guide.
    user       <dataDir>/skills (e.g. ~/.bb/skills).
    project    Shared project skills, then the main folder's .bb/skills.

  A project skill overrides a user or plugin skill with the same name. Two
  skills with the same name within one source collide and are both dropped.

  bb registers skills from additional folders as read-only shared project
  skills. The main folder's .bb/skills and existing shared project skills
  take precedence. Among additional folders, the first one containing a skill
  wins. Within one folder .bb/skills wins over .agents/skills regardless of
  the order in which you selected the sources.

  User skill roots, directories, and SKILL.md entries may be symlinks. Project
  skill and command links must stay within the folder or repository boundary.
  Supporting files inside injected skill trees must be ordinary files/directories.
  A skill may hold at most 10,000 files, nested at most 24 directories deep.
  In a user or plugin skill, a file or folder name must not contain a
  backslash, and a top-level name must not be a drive name such as `c:`.
  bb leaves a skill that breaks these rules out of the catalog and logs a
  warning naming it; other skills and threads are unaffected.
  `bb skill install` refuses such a skill.
  When a thread starts or a message is sent, the machine copies each skill.
  A skill it cannot copy, for example because the server no longer offers it,
  is left out of that thread with a warning in the host daemon log; the thread
  still starts. The machine re-checks its cached skill files and fetches them
  again when they no longer match.
  Listings collapse skills that share a name and identical SKILL.md content
  across roots; different content or a different name stays distinct. Existing IDs still address the original
  registration. Linked registrations are read-only. Codex receives a selected
  skill as a structured name/path input, including when steering an active turn.

  Use `bb skill list` to inspect installed and discovered skills and copy the
  opaque skill ID. `bb skill show|files <skill-id>` reads that exact skill;
  `bb skill show <skill-id> --json` returns the revision required by `bb skill
  update <skill-id> --revision <sha256>`. `bb skill delete <skill-id>` and
  update are restricted to editable, user-owned skills. These folder-scoped
  commands default to `BB_PROJECT_ID`, then the personal project; pass
  `--project` or `--environment` when a different folder is required.

  Use `bb skill search [query]` to browse skills.sh (no query lists what is
  trending; `--page` starts at 0 and `--per-page` defaults to 24). JSON
  `installs` counts the `ranking` window; `lifetimeInstalls` may be null. Use `bb skill registry detail
  <registry-skill-id>` to inspect metadata and the bounded file preview, and
  `bb skill install <registry-skill-id>` to install that canonical registry
  identity into bb user skills. Registry commands are server-wide and do not
  accept folder selectors.

  Use `bb skill install-cli-skills` to copy bb's built-in CLI skills into a
  machine's global agent skill roots (`~/.agents/skills` and
  `~/.claude/skills`) so agents running outside bb can drive it. It installs on
  every connected persistent machine unless you pass `--machine <id-or-name>`
  (repeatable; required for a sandbox) (Settings → General → Skills has the same action). Machines install
  independently, so the command reports each machine's outcome and exits
  non-zero if any failed. The install replaces a previously installed copy of
  the same skill and leaves other skills alone. `bb skill cli-skills-status`
  reports whether each machine is installed, out of date, missing, or unknown
  (disconnected or unreachable).

  Use the skill-creator skill to author and iterate on skills.

BB guide plugin:

  The enabled-by-default BB guide plugin owns the BB introduction and the
  bb-cli, bb-plugin-authoring, skill-creator, and publish-a-plugin skills. Settings → Installed
  plugins → BB guide exposes introduction, a master skills switch, and one
  switch per skill. All default to true. Use:

    bb plugin config bb-guide set introduction false
    bb plugin config bb-guide set skills false
    bb plugin config bb-guide set bbCli false
    bb plugin config bb-guide set pluginAuthoring false
    bb plugin config bb-guide set skillCreator false
    bb plugin config bb-guide set submitPlugin false   # publish-a-plugin

  Changes apply when agent configuration is next assembled. They do not erase
  existing conversation text or disable independently installed copies.
