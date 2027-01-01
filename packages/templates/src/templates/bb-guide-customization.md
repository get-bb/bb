---
kind: instruction
title: bb Guide — Customization
summary: Command reference for the bb app theme, server-backed settings, keyboard shortcuts, sidebar preferences, host files, and voice transcription.
intent: Explain the CLI theme surface, server-backed app settings, and the remaining app-wide customization commands.
editingNotes: Keep flags accurate against the CLI implementation. Theme details live in the bb-cli skill's references/theming.md. Bundled plugins document their settings in the plugins chapter and their skills, not here.
---

Customization commands

Bundled plugins such as Keep Awake, Concurrency limit, Thread list, and Push
notifications own their settings and commands; run `bb guide plugins`.

Theming — the app-wide palette and typography

`bb theme` controls a set of CSS-variable overrides for the app palette and
typography, persisted server-side and applied live to every open window.
Light/dark mode is a separate per-client setting the theme layers on top of.
Custom themes live on
disk, one folder per theme, at <bb-data-dir>/theme/<name>/theme.css (the packaged
app uses ~/.bb/theme/…). The folder name is the theme id.

bb theme list Built-in and custom themes; shows the active one
bb theme dir Print the custom-theme directory (where to author)
bb theme set <id> [--favicon-color <color>]
Activate a theme (built-ins: default, nord,
dracula, solarized, gruvbox, catppuccin),
preserving the favicon color unless the flag
supplies the complete selection
bb theme show [id] [--css] Print the active palette, or resolve <id> without
activating it; --css dumps the CSS
bb theme reset Back to the default theme; preserve favicon color
bb theme favicon set <color> Set favicon color; preserve the active theme
bb theme favicon reset Reset favicon color; preserve the active theme

To author a custom theme, run `bb theme dir`, write <that-dir>/<name>/theme.css,
then `bb theme set <name>`. A name has at most 64 characters, starts with a
letter or digit, then uses letters, digits, `.`, `_`, or `-`; avoid built-in
ids. Optional `pierre-dark.json` / `pierre-light.json`
(or a `theme.json` `codeTheme` field) ship the matching code colors. Built-in
palettes use the matching Shiki pair. The full design-token reference is in
the bb-cli skill (references/theming.md).

Theme CSS can override typography as well as colors. `--font-terminal` controls
the integrated terminal's font family independently of `--font-mono`; set it in
the theme's `:root, .light` block and end the stack with a generic fallback.

Favicon colors are `default`, `red`, `orange`, `yellow`, `green`, `teal`,
`blue`, `purple`, and `pink`. Theme and favicon-only commands carry the other
appearance value forward explicitly.

Hovering a palette in Settings → Appearance previews it live in that window
without saving; `bb theme show <id>` is the CLI counterpart.

Add --json to any theme command for machine-readable output.

Server-backed settings

Settings stored server-side apply to every window and survive restarts.

bb settings show
bb settings ai-services
bb settings ai-services set <thread-title|commit-message|voice> <automatic|off|service-id> [--plugin <plugin-id>]
bb settings ai-services test <thread-title|commit-message>
bb settings general <key> <value>
bb settings replay-onboarding
bb settings completed-turns [provider-id] [collapse|flat|default]
bb settings experiment <key> <value>
bb settings usage [--machine <id-or-name>] [--refresh]
bb settings cli-command [install|remove]
bb settings version [--force]
bb settings reload Reload bb-managed configuration

AI services: `bb settings ai-services` shows which AI service writes thread
titles (and so branch names), commit messages, and voice transcripts, plus
every service a plugin registers and whether it is ready. `set` picks
`automatic` (bb cloud first, then all other compatible services by plugin id
and service id in lexicographic order, including third-party plugins), `off`,
or one service id; a picked service is never swapped for another. A service is
identified by its plugin and its id, so two plugins may use the same id; pass
`--plugin <plugin-id>` when they do. `test` runs a sample title or commit
message through the current choice. Settings → AI services has the same
controls. Each plugin chooses its own model. The removed `BB_INFERENCE`,
`BB_INFERENCE_FALLBACK`, and `BB_TRANSCRIPTION` variables are ignored with a
warning in `~/.bb/config.json`, and `bb-app config set` refuses them.

General keys: `bb settings general` accepts any key from `generalSettings` in
`bb settings show`; an unknown key or wrongly shaped value is rejected with the
list of known keys. Boolean preferences take `true`, `false`, `on`, or `off`,
and `null` clears a preference that can be unset. Most appear in Settings →
General. Machine-related keys (`machineServerUrl`, `serverAccessOrder`,
`localNetworkEnabled`, `machineGitCredentialsEnabled`) are covered
in `bb guide machines`; prefer `bb server access` for the route keys.

- `showDiagnosticEvents` (default false) shows provider environment resolution
  (variable names and sources; values only where a plugin records them) and
  unhandled provider events in the timeline. Warnings, errors, and model
  fallback stay visible either way.
- `steerActiveThreadOnEnter` (default true for a new install; an earlier
  install with saved settings or work keeps false): when on, Enter steers a
  running thread and Command+Enter queues a follow-up; when off, those are
  reversed. Shift+Enter inserts a newline.
- Git changes above the composer, the Commit button (off by default) and the
  pull request above the composer are plugin settings:
  `bb plugin config bb--git set showGitChanges false`,
  `bb plugin config bb--git set showCommitButton true` and
  `bb plugin config bb--github-pr-status set showPullRequest false`.
- `keepHistoryAfterContextClear` (default false; Settings → General → Show
  messages from before a context clear): true keeps a cleared thread's earlier
  messages above the `Context cleared` boundary in the timeline, outline, and
  message lookups. The next prompt still starts a fresh provider conversation,
  and the context meter still resets.
- `summarizeShellCommands` (default true; Settings → General → Summarize shell
  commands): false stops titling shell commands that read, list, or search files
  with a summary such as `Searched for X`. Each command row then shows its
  command and expands to the command and its output.
- `confirmThreadArchive` (default true): set false to archive parent and child
  threads in the app without the confirmation popup; the toast still offers
  Undo. CLI and SDK archive calls are always non-interactive.
- `confirmDesktopQuit` (default true; Settings → General → Ask before
  quitting): asks before the desktop app quits while its bundled server has
  working agents. The desktop reads it from its bundled server only, so set it
  there; the switch shows only in desktop windows on that server. false (switch
  off) quits without asking; the dialog's Don't ask again saves false too.
  Cancel keeps the window and runtime. Logout, shutdown, and updater restarts
  skip the dialog, and an attached server keeps running.
- `terminalCopyOnSelect` (default true; Settings → General → Terminals → Copy
  on select) copies completed terminal selections exactly and shows "Selection
  copied". Text elsewhere in the app is unchanged. Set it with
  `bb settings general terminalCopyOnSelect <true|false|on|off>` or SDK
  `system.updateGeneralSettings`. Explicit Copy/Paste work when off. Supported
  Linux browsers use native primary selection for middle-click paste,
  independently of this preference, never the regular clipboard as a fallback.
- `streamerMode` (default false) hides every `customModels` entry from
  `~/.bb/config.json` in all model lists (pickers, `bb provider models`, and
  the SDK) during a screen share. The entries stay in the config file; a
  request that names a hidden model still runs with it, and default model
  resolution still sees the full list.
- `allowFastServiceTier` (default true; Settings → Providers): false hides the
  service tier control and runs new turns at the default service tier,
  including explicit requests for any other tier (fast, Codex ultrafast), saved
  project defaults, automations, and messages queued before the change. Project
  defaults saved while it was off retain the default tier.
- `managedBranchPrefix` (default `bb/`, at most 64 characters) prefixes every
  branch bb creates for a worktree or a new checkout branch: the default gives
  `bb/fix-login-flow-thr_ab12cd34ef`, `sawyer/wt-` gives
  `sawyer/wt-fix-login-flow-thr_ab12cd34ef`, and an empty value gives no
  prefix. bb rejects a prefix that cannot start a valid git branch name.
  Existing branches keep their names.
- `providerOrder` (default `[]`) is a JSON array of provider ids, and
  `defaultProviderId` (default `null`) names the default provider; `null`
  clears it.
- `mutedMcpSignIns` (default `[]`) is a JSON array of
  `{"providerId","server"}`. bb drops the notice that an agent's MCP server
  needs you to sign in again for each entry, for example
  `bb settings general mutedMcpSignIns '[{"providerId":"codex","server":"linear"}]'`.
  The value replaces the whole list, so read it with `bb settings show` first;
  `'[]'` clears it. The notice's Don't remind me again adds an entry, and
  Settings → Providers → Muted sign-in notices removes one.
- `idleProviderSessionTimeoutMinutes` (default `30`; Settings → Providers → Configuration → Release idle agent sessions) sets how long an agent can sit idle after its last turn before every machine stops its provider process. Allowed values are `0` (ASAP), `5`, `10`, `30`, and `60`, for example `bb settings general idleProviderSessionTimeoutMinutes 5`. Machines check every five minutes, so release can take up to five minutes beyond the timeout. Changes apply live and on reconnect. Only restorable sessions without active or pending work are eligible; threads keep their history and resume on the next message. `bb thread stop` still releases a runtime manually. This is not a limit on loaded processes or memory. Read the value with `bb settings show`; SDK callers use `system.config()` and `system.updateGeneralSettings({ ...config.generalSettings, idleProviderSessionTimeoutMinutes: 5 })`.
- `telemetryEnabled`: see Telemetry below.

`bb settings replay-onboarding` clears `onboardingCompletedAt`, so the
first-run setup guide (connect an agent, add projects, pick plugins, set up
devices) shows again in every open client. Settings → Help & community →
Setup guide has the same button.

`bb settings usage --refresh` fetches fresh provider usage; ordinary reads may
reuse results for 10 seconds. The SDK equivalent is
`bb.sdk.system.usageLimits({ refresh: true })`. It reports only the provider
accounts signed in on one machine. For Account Pooler accounts and the
Provider usage panel, see the `provider-usage` skill.

Command line: Settings → General → Command line puts the `bb` command on PATH
on the computer that runs the bb server, so the user, a script, or an agent
running outside bb (such as Claude Code or Codex) can control bb; threads in bb
already have `bb`. `bb settings cli-command` shows the state, and `install` or
`remove` changes it. Install links the launcher at `~/.bb/bin/bb` into a PATH
folder such as `~/.local/bin` (on Windows it adds `~/.bb/bin` to the user
PATH). bb never replaces another `bb`: install is refused while one runs first
in a new terminal. The exception is the `~/.local/bin/bb` a bb machine install
added, which install replaces with the launcher. Only an installed bb
(`npx bb-app` or the desktop app) offers this; a source checkout does not.

Completed turns: `bb settings completed-turns` lists how each provider shows a
finished turn: `collapse` folds the turn's work into one "Worked for" row and
keeps the final answer visible, and `flat` keeps every step visible. Each
provider has a default (Claude Code is `flat`, the other first-party providers
`collapse`); `--json` shows whether each value comes from your setting or that
default. `bb settings completed-turns <provider-id> <collapse|flat>` overrides
it for that provider, and `default` removes the override. It applies to
existing threads too, including `bb thread log`. Settings → Providers has the
same per-provider switch.

Reasoning: the model picker shows a slider for models whose reasoning levels
are ordered. Click the level name for the full list. A separate mode button
(such as ∞ for Persistent) selects that level instead of the slider value; click
again to restore the previous effort. Models with other custom levels show only
the list. From the CLI, pass `--reasoning-level`; see
`bb guide thread-messaging`.

App links: explicit Markdown links to apps such as Linear and Reflect open on
the viewing device, with confirmation unless that scheme was previously
allowed. Choose Always allow to save an approval on that device. Settings →
General → Links → App links can revoke approvals. All clients store
approvals locally for the current BB site and device profile. They do not sync
across devices or server addresses. The Plugin SDK can list and revoke the
viewing client's approvals; there is no CLI command that reads or modifies a
remote client's localStorage.

Reading a thread removes a thread's push, web, and desktop
notifications once the thread is read on any client, and a thread open in a
visible, focused bb window or tab gets no web or desktop system notification.

A running thread's changes, pull request, and parent and child threads sit in a
card at the upper-right of its pane, opened or pinned from the header; phones
keep them above the composer.

bb runs agent processes and setup and teardown scripts at a lower CPU priority
(and, on macOS, the bb server and daemon with application scheduling) so it
stays responsive under heavy agent load; terminals keep normal priority.

A machine stays connected through a network drop of under 30 seconds: its
daemon resumes the same server session, so terminals and running requests carry
on, instead of opening a new one.

Thread row metadata adds Organize → Rows → Metadata to the built-in thread list,
a line under each thread title where plugins show details such as the pull
request number.

Updating when idle adds a "Restart and update bb automatically" switch to
Settings → Updates (`bb updates app auto on|off`) that has bb check for updates
every hour and restart into a new version once no thread is running, and
enables `bb updates app apply --when-idle`; see `bb guide machines`.

Experiments: `bb settings experiment <key> <true|false>` toggles a default-off
experiment (Settings → Experiments). Experiments that
gate a feature are documented with it: `serverMove` in `bb guide machines`,
`performanceDiagnostics` under Server performance diagnostics below.
`connectWebSockets` (Connect WebSockets) routes plugin RPCs from the owner's
browser, desktop app and mobile app, and machine event batches, over WebSockets
on bb connect. This is
off even for early adopters. Use `bb settings experiment connectWebSockets true`
or `system.updateExperiments({ connectWebSockets: true })` for this server.
Set it to false to return new calls to HTTP. Older clients and unsupported
requests keep using HTTP. Check the result of an interrupted write before
retrying it. While it is on, the server log gets "Connect plugin socket usage"
and "Connect event socket usage" lines with call counts, failures and times.
One plugin call in 50 stays on HTTP to compare speed.
`compactExpiredCache` offers a Compact chip in the composer when an idle
thread's prompt cache has expired and its context holds at least 100k tokens;
see `bb guide thread-messaging` for `--compact-first`.
`serverRoutes` lets machines learn every available server access route and
connect over the first one that answers, and adds Settings → Devices, where
`bb access require-sign-in on` makes every device other than the server machine
sign in with a pairing code; see Server access and Sign in other devices in
`bb guide machines`. It defaults on for early adopters. Turning it off, or on
again, also turns Require sign-in off.
`pluginUpdates` lists plugin updates on Settings → Updates with Update and
Update all, and counts them in the sidebar updates badge; see `bb guide plugins`.
`inlineVisEmbedAssets` embeds the images, media, scripts and stylesheets an
HTML file shown with `::inline-vis` references into the page, so they load
over bb connect. It defaults on for early adopters.
`replyToThreads` shows the Bulk reply plugin's Reply to N threads in the
sidebar selection menu, one composer that sends a follow-up to every selected
thread; `bb bulk-reply send` does the same from the CLI. It defaults on for
early adopters.
`bbHarness` adds bb harness to the model picker: an agent that runs inside the
bb server and reaches machines only through its tools, so a thread needs no
project and no machine. It defaults on for early adopters. While it is off, the
bb harness plugin registers nothing and its threads can be read but not
continued.
`bb settings experiment dots true` enables the built-in Dots plugin. Connect
ChatGPT and add individual conversations in Settings → Plugins → Dots. Turning
it off stops sync without deleting imported threads.
`bb settings experiment grokBot true` enables the built-in Grok Bot plugin. Sign
in and add individual bots in Settings → Plugins → Grok Bot, or with
`bb grok-bot add`. Turning it off stops sync without deleting imported threads.

`bots` adds Bot to the model picker for threads with memory, goals and scheduled
check-ins. Share a Bot like any other thread. It requires `bbHarness`. Enable it
with `bb settings experiment bots true`. Turning it off stops new check-ins
but keeps existing threads and schedules.
`sharing` lets you invite other people to this bb and choose what each may see and
do; it needs Require sign-in. See `bb guide people`. While it is off, only the owner
can use the bb, and the people and their roles are kept.
`storedTimeline` keeps each thread's timeline ready to show instead of
rebuilding it from the thread's history. It defaults on for early adopters.
Turning it off with `bb settings experiment storedTimeline off` goes back to
rebuilding and removes the kept rows.
`bb settings general earlyAdopter on` (Settings → Experiments → Become an early
adopter) turns on the experiments marked Early adopter, currently
`compactExpiredCache`, `pluginUpdates`, `serverRoutes`, `inlineVisEmbedAssets`,
`replyToThreads`, `bbHarness`, `bots`, `dots`, `grokBot`, `sidebarPagination`, and
`storedTimeline`. An experiment you set yourself keeps your value.

Launcher settings

`bb-app config` and `bb-app env` reload runtime settings in a running server,
but the CLI identifies settings that are startup-only, including binding/ports,
data and the dev-app port, telemetry, inherited skill roots, and
`BB_LOG_LEVEL`. Use `bb-app config`, not `bb-app env`, to change `BB_APP_URL`
live. After a startup-only change, run `bb-app stop && bb-app start` or restart
the desktop app; until then, changing or unsetting `BB_SERVER_BIND_HOST` does
not close a previous `0.0.0.0` listener.

`--server-bind-host 0.0.0.0` (or `BB_SERVER_BIND_HOST=0.0.0.0`) listens on
every interface for direct remote access; containers must also publish the
port. To reach bb from a trusted LAN without a restart, prefer
`bb server access add local-network` (`bb guide machines`). BB accepts
request hosts that are `localhost`, IP addresses (including LAN and Tailscale
IPs), the hostname of an available server access route (such as the Tailscale
plugin's Serve address), or the hostname in
`BB_APP_URL`. For a custom DNS name
or reverse proxy, run `npx bb-app config set BB_APP_URL https://bb.example.com`
before connecting, including from the CLI or SDK; forwarded host headers cannot
authorize an unconfigured name. BB Connect needs no additional configuration.

Keyboard shortcuts

Settings → Keyboard records per-command shortcut overrides, persisted
server-side and applied live to every connected window, including desktop menu
accelerators. Reset removes an override and returns to bb's current default;
`disabled` explicitly unbinds a command. `Mod` means Command on macOS and
Control on Windows/Linux. The complete default table is in docs/configuration.md.

bb settings keyboard list
bb settings keyboard hints <true|false>
bb settings keyboard set <command> <shortcut|disabled> [--platform mac|windows|linux]
bb settings keyboard reset [command] [--platform mac|windows|linux]

`keyboard list` prints core command ids with their effective bindings, plus
every saved override; examples include `panel.previousTab` / `panel.nextTab`,
`pane.focus.left|right|up|down`, `pane.maximize.toggle`, and the initially
unbound `panel.fullScreen.toggle`. A focused terminal keeps the keys a shell
reads: keys without Ctrl, Alt or Cmd (Escape, Enter, arrows, typing) and plain
Ctrl+letter, Ctrl+Space, Ctrl+[, Ctrl+], Ctrl+\ and Ctrl+/. Every other bound
shortcut, including function keys, runs its command from the terminal. That is
why `terminal.find` is `Cmd+F` on macOS and `Ctrl+Shift+F` elsewhere. `hints` (default true) shows or hides the delayed shortcut
badges shown while holding the modifier key; shortcuts work either way.

`history.back` / `history.forward` (`Mod+[` / `Mod+]`) follow the pages opened
in the current window, like the sidebar arrows. `thread.previous` /
`thread.next` follow sidebar order instead: `Mod+Shift+[` / `Mod+Shift+]`
on desktop and `Control+Shift+[` / `Control+Shift+]` on the web.
Each press advances from the last thread the shortcut opened, even while that
thread is still loading.

`thread.rename`, `thread.archive`, `thread.markRead`, and `thread.pin` start
unbound and act on the focused pane's open thread; Mark read and Pin toggle
like the matching thread menu item.

`settings.search` (`/`) focuses the Settings search field. It works only on
the Settings page, outside fields, editors and menus, so it can be rebound to
another bare key; page commands on different pages never conflict.

An open question card binds `question.select.1`–`9` (`1`–`9`),
`question.submit` (`Mod+Enter`: Next, or Submit on the last question),
`question.previous` / `question.next` (`ArrowLeft` / `ArrowRight` with focus
in the card), and `question.cancel` (`Mod+.`). They skip text fields outside
the card. In the card's answer field, `Enter` goes to the next question or
submits and `Shift+Enter` adds a line.

An override can be scoped with `--platform`; without it, it applies on all
platforms. A platform-specific override takes precedence over a general one,
including when disabled. Scoped `set` and `reset` keep other platforms'
overrides; unscoped `set` updates the general override, and unscoped `reset`
clears every scope for the command (or every command if omitted). The SDK uses
`system.updateKeyboardSettings` to write and `system.config` to read bindings.

Plugin commands use `plugin:<plugin-id>/<command-id>` as their binding ID, for
example `bb settings keyboard set plugin:example/open-issue Mod+Shift+I`;
`reset` restores the plugin's default. Overrides survive plugin disable,
re-enable, and reload. Commands without defaults start unbound, and
conflicting plugin defaults stay unbound. Plugin defaults resolve in each app
window, not in `keyboard list`, so CLI/SDK callers should clear conflicting
explicit bindings in the same update.

Sidebar preferences

`bb settings ui` reads and writes server-side sidebar preferences shared by
every window, device, and the CLI. The same registry stores which thread Info
panel sections are collapsed (`infoPanel.collapsedSections`), whether a
thread pane's thread context card stays pinned open (`threadContextCard.pinned`),
which of its sections are folded (`threadContextCard.collapsedSections`), whether
the sidebar update button includes provider CLI updates
(`sidebar.updates.providerCli`), and which updates its card's Skip button hid
(`sidebar.updates.skipped`). The button stays hidden until an update outside
that list arrives; `bb settings ui reset sidebar.updates.skipped` shows it
again.

bb settings ui list [--json]
bb settings ui get <key> [--json]
bb settings ui set <key> <value> [--json]
bb settings ui reset <key> [--json]

`list` prints every key with its value, revision, and a short description.
`set` takes plain strings for enum and provider keys and JSON for lists, maps
and `null`; it retries once if another writer changed the key. `reset` writes the
default. The SDK offers `sdk.system.uiPreferences.list()`, `.set()`, and
`.reset()`.

The thread list is drawn by `sidebar.threadListProvider`, which defaults to
`__automatic__`: the first installed thread list plugin other than the bundled
Thread list plugin (`thread-list/thread-list`), or the bundled plugin when
there is none, so installing a thread list plugin switches to it. Select one
with `bb settings ui set sidebar.threadListProvider <plugin-id>/<slot-id>`, or
reset to restore Automatic. A selected list whose plugin is disabled or
uninstalled behaves as Automatic until it returns. The bundled Thread list
plugin keeps its own layout (organization mode, sort, grouping, hidden and
collapsed groups) and copies the legacy `sidebar.*` layout keys from here only
once; change its layout with `bb thread-list prefs` (see `bb guide plugins`).

The composer's input box is drawn by `composer.provider`, which defaults to
`__automatic__`: the first composer plugin you installed, or the bundled
Composer plugin (`bb--composer/composer`) when there is none. Pick one with
`bb settings ui set composer.provider <plugin-id>/<slot-id>`, or reset to
restore Automatic. A selected composer whose plugin is disabled or
uninstalled behaves as Automatic until it returns. With no composer plugin
enabled, no composer is shown.

Every surface only one plugin can draw follows the same rule, bb's own
plugins included: your pick wins while its plugin is enabled, otherwise
Automatic uses the first plugin you installed (by plugin id), then bb's own
(bundled or from bb's official marketplace), then bb's built-in view. Besides the thread list, navigation and composer
keys, the picks are `terminal.provider`, `diff.provider`, `sourceCode.provider` and
`threadHeader.titleProvider` (the last three also take `__builtin__` for bb's own), and
the JSON maps `fileOpener.byExtension`, `fileOpener.byFilename` (for files
an opener claims by whole name, such as `dockerfile` or `.env`),
`codeFence.byLanguage`, `messageDirective.byName` and `pluginPart.byName` (parts
and UI services of plugins), where a missing key means Automatic. For a UI
service, Automatic is the plugin it is named after;
`{"tasks/view":"team-tasks/tasks/view"}` uses another one. A message
directive several plugins claim has no automatic winner: it shows a plugin
picker in the message until you pick one there or, for example, with
`bb settings ui set messageDirective.byName '{"task":"tasks/task"}'`. Each
choice sits with what it changes: Settings → Appearance for the composer,
thread list, navigation, renderers and header title, Appearance → Markdown
for code blocks and directives, and Settings → Files → File openers.

A vertical rail of destinations sits on the left edge of the sidebar on every
screen size. Home is at the top and returns to the last thread; the visible
destinations (Plugins, Skills, and plugin panels) follow; More holds hidden
destinations and Customize navigation; Settings is at the bottom. New thread sits in
the sidebar header and cannot be hidden from the rail. The list beside the rail swaps between
the thread list, Plugins, Skills, and Settings, and collapsing the sidebar
hides that list and leaves the rail. Rail order and visibility are
`sidebar.pluginPanelOrder` and `sidebar.visiblePluginPanels`. In the macOS
desktop app, wide windows add a title bar holding the window controls, Back
and Forward, and the sidebar toggle; the sidebar and page sit in a card below
it. On narrow windows and phones the rail sits inside the drawer: Home,
Plugins, Skills, and Settings swap the list beside it and leave the drawer
open, and a plugin page closes it.

The rail and the top list below are the two layouts of the bundled Navigation
plugin, a built-in you can fork like the thread list.
`sidebar.navigationProvider` picks what draws the navigation:
`navigation/rail` (the rail above), `navigation/top-list` (labeled rows above
the thread list), another navigation plugin as `<plugin-id>/<slot-id>`, or
`__automatic__` (the default: the first navigation from another plugin, else
`navigation/rail`). Pick one in Settings → Appearance → Navigation, or:

bb settings ui set sidebar.navigationProvider navigation/top-list
bb settings ui reset sidebar.navigationProvider

The top list puts the visible destinations, New thread among them, and More
above the thread list, moves Settings into the footer, and adds a Back to app
row to the Settings, Plugins, and Skills lists. New thread can be reordered
and hidden like any other row there. Collapsing hides the whole sidebar, and
the macOS desktop app drops the separate title bar. A navigation plugin
declares whether it draws a rail or a list, and gets the matching layout; a
list navigation can also bring its own controls beside the sidebar toggle.
The same order and visibility keys apply to every provider.

Footer actions: `sidebar.footerOrder` and `sidebar.hiddenFooterItems` are
string lists of `builtin:settings` (top list only), `builtin:mobile`,
`builtin:report-bug`, or
`plugin:<encoded pluginId>/<encoded registrationId>`. They survive plugin
reloads and temporarily unavailable plugins; new items are visible by default.

bb settings ui set sidebar.hiddenFooterItems '["plugin:bb--provider-usage/usage"]'
bb settings ui reset sidebar.hiddenFooterItems

In the app, the sidebar footer's More menu holds hidden actions and actions
that don't fit; Settings → Appearance → Sidebar footer, or right-clicking an
action, edits the footer.

The command palette's thread search has its own Active/Archived filter, which
is browser-local: it is not a server setting or a CLI/SDK option. In the sidebar,
use Filter for Active, Archived or both (`threadLifecycles`). Select both to
see archived children under their active parents. The Archived button opens
a separate view grouped by archive date (`showArchived`). The back arrow beside
Archived restores the filtered list. Uncheck Archived in Customize list to move the
button into More (`hiddenGroups` includes `archived`).

Sidebar width and open state are per window and stay local to the browser.

Host files and voice transcription

bb file read|write|list|paths|mkdir|move|remove ...
bb voice transcribe <audio-file> [--type <mime>] [--prompt <context>]
--type defaults to audio/webm

`bb file` supports `--host` for remote machines and `--root` on mutating
commands to confine access beneath an absolute directory. `bb file write`
takes exactly one of `--content` or `--stdin`; `bb file paths` lists files and
directories unless `--files` or `--directories` narrows it. `bb file list` and
`bb file paths` include dot-prefixed entries; pass `--no-hidden` to skip them.
Both skip a default set of dependency and cache directories such as
`node_modules`, `.venv`, `.pnpm-store`, and root-relative `.claude/worktrees`;
`--exclude <names...>` replaces that set. Entries match basenames at any depth
or exact root-relative paths using `/` separators. Use
`--json` for metadata and machine-readable results.

`bb file remove` needs `--yes` without a terminal. `bb file remove --recursive`
and `sdk.files.remove({ recursive: true, ... })` first stop processes whose
working directory is inside the directory, including dev servers in nested
checkouts (macOS and Linux only).

Voice transcription uses the Voice input service chosen with
`bb settings ai-services set voice <automatic|off|service-id>`. bb accepts
recordings up to 25 MB, and each service may set a lower limit; Codex takes up
to 20 MB. These limits apply to the app, SDK, and CLI. The app's microphone
choice is per browser and has no `bb` command. Right-click the composer
microphone, press Shift+F10, or click the Microphone control in Settings →
Voice Input to open preferences in a desktop popover or mobile drawer.
Opening starts a local waveform preview; closing releases it. Recording
controls contain cancel, stop, and send; preferences are available while idle.

Missing or unreadable inputs fall back to the system default, then other
available inputs. Permission denials do not trigger fallback. A disconnect
switches inputs in the same recorder, preserving captured audio. A reconnected
preferred device is used on the next recording. A missing preference alone
shows no warning. Capture failures warn on the idle microphone; five seconds
of near-silent audio warns in the preview or recording row without switching
inputs or stopping capture. Preview audio is never saved or transcribed.

Telemetry

Anonymous usage telemetry is controlled by Settings → General → Privacy &
diagnostics, `bb settings general telemetryEnabled false`, or SDK
`system.updateGeneralSettings` with `telemetryEnabled`. The saved preference
takes effect immediately. `BB_TELEMETRY=false` always disables telemetry, even
when the saved preference is enabled.

Mobile app downloads

Settings → Mobile links the iOS TestFlight
(https://testflight.apple.com/join/T9MayTMb) and the Android APK from the
public `get-bb/bb` GitHub `android-testing` release (`bb-android.apk`), and
pairs either app through Add mobile device. `bb settings mobile-app --json` or
SDK `system.mobileAppDownloads()` returns both links. Add `--details --json`
or call `system.mobileAppReleases()` for the Android version, build, size, and
upload date; `android` is `null` when that metadata is unavailable, and the
links still work. Inside the Android app, this page compares the installed
native build number with the published APK. Older apps without build reporting
cannot determine update status. Installed version and build are device-local;
CLI and SDK metadata report the published APK.

Server performance diagnostics

Start with `bb-app --perf-diagnostics` or `BB_PERF_DIAGNOSTICS=1` (restart to
change), then run `bb settings experiment performanceDiagnostics true|false`.
Collection needs both; it adds overhead and writes CPU profiles every 30 seconds
to `$BB_DATA_DIR/logs/performance/` (kept 12 hours), which contain local paths.
It also logs `Slow SQLite query plan` warnings to the server log for queries
whose plan walks a large table or picks a weaker index.
Open a `.cpuprofile` in Chrome DevTools.

Desktop Settings → Server → **Show This Mac** (or **Show This Computer** off macOS)
defaults to checked and is disabled while This Mac/Computer is selected.
Unchecking hides the built-in server from server choices
while another server is active and alternatives exist. It stays listed when
active or when it is the only choice. This setting does not stop the local
runtime or change the active server.

The desktop stores `showBuiltinServer: false` in `<userData>/server-target.json`;
missing means shown, and saving the default omits the field. Other top-level
metadata is preserved. This is a desktop-local preference, with no server
settings CLI/SDK endpoint. Builds with tolerant readers ignore the field and
may drop it on save; older strict readers can reject the whole file, so keep a
backup before rolling back to a build predating the tolerant-reader fix #5286.

Outbound networking

bb's own server, daemon, and worker processes trust OS-managed certificate
authorities and enable Node's environment proxy support by default; terminals,
provider CLIs, and agent shells keep the user's Node networking defaults. Configure `HTTP_PROXY`,
`HTTPS_PROXY`, and `NO_PROXY` with `bb-app env set` or in the launch environment;
include `localhost,127.0.0.1,::1` in `NO_PROXY`. `NODE_EXTRA_CA_CERTS` adds a PEM
bundle. `NODE_USE_SYSTEM_CA=0` and `NODE_USE_ENV_PROXY=0` opt out of the defaults.
Restart bb after changes. Proxy support requires Node 22.21+, 24.5+, or 26;
daemon WebSockets follow it, but other custom socket/agent libraries can still
bypass it.

Resume interrupted threads after a restart is available in Settings → General (default off). Toggle it with `bb settings general resumeThreadsAfterRestart true` or `false`, or through the SDK’s `system.updateGeneralSettings`. Existing experiment opt-ins are preserved.
