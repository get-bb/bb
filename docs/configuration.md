# Configuration

The packaged `npx bb-app` flow stores persistent package settings under
`~/.bb/config.json`, provider environment values under `~/.bb/env.json`, and
client SSH target mappings under `~/.bb/client.json`.

Use `bb-app config` for non-secret bb settings and `bb-app env` for provider
credentials and provider-specific environment:

```bash
npx bb-app config set BB_APP_URL https://<machine>.<tailnet>.ts.net
npx bb-app config list
npx bb-app config unset BB_APP_URL
npx bb-app config refresh
npx bb-app env set OPENAI_API_KEY <key>
npx bb-app env list
npx bb-app env unset OPENAI_API_KEY
```

`bb-app config list` shows non-secret values. `bb-app env list` redacts every
value and only shows whether a key is set. When targeting a non-default
running instance, pass the same `--data-dir` and `--server-port` to
`bb-app config` or `bb-app env` so they write the right file and refresh the
right server.

Launcher status output is plain when stdout is redirected, including in CI.
Set `FORCE_COLOR=1` to request color or `NO_COLOR=1` to disable it; `NO_COLOR`
takes precedence. In-place progress updates require a stdout TTY.

## Outbound proxies and trusted certificates

The packaged server and daemon launchers start bb's own Node processes with
`--use-system-ca` and `--use-env-proxy`, and bb's forked workers and provider
bridge workers inherit them.
The flags are not exported as environment variables, so terminals, provider
CLIs, and agent shells keep the Node networking defaults of the user's
environment. `--use-system-ca` adds OS-managed certificate authorities to Node's
bundled roots; `NODE_EXTRA_CA_CERTS` still adds a PEM bundle. Set
`NODE_USE_SYSTEM_CA=0` or `NODE_USE_ENV_PROXY=0` before launch to opt out.

Set `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` (or their lowercase forms) in the
launch environment or with `bb-app env set`. Proxy URLs need an `http://` or
`https://` scheme: when any `HTTP_PROXY`/`HTTPS_PROXY` variable (either case)
lacks one, such as `proxy.corp:3128`, bb starts that Node process without
`--use-env-proxy` and prints a `BB_INVALID_PROXY_ENV` warning instead of letting
Node fail at startup. bb checks this against each process's final environment,
including forked and provider bridge workers that inherit the flag. When a
process keeps `--use-env-proxy` with a proxy set, bb appends
`localhost,127.0.0.1,::1,[::1]` to its existing `NO_PROXY`/`no_proxy` values
(a `*` entry is left as is), so local bb connections stay direct; that process's
children inherit those entries. Restart bb after changing these settings;
existing sockets and workers keep their startup configuration.

Built-in proxy support requires Node 22.21+ or 24.5+ (or Node 26); on older
supported Node releases the launcher omits `--use-env-proxy`. The daemon's
server WebSocket and bb connect tunnel use Node's global agents, so they follow
the same proxy and `NO_PROXY` settings. Libraries that create their own agents
or sockets can still bypass Node's global proxy support; these launch defaults
do not configure those libraries or the OS proxy settings.

## Host executable discovery

Core process launches and the Plugin SDK process helpers share one resolver.
It reads the user's login-shell PATH (or Windows user/machine registry PATH),
and adds the running Node's directory and standard user tool directories to
every child PATH. When the PATH is the one bb started with, the login-shell
PATH comes first; when a caller passes a different PATH, its entries come first
and the login-shell PATH and standard directories follow. Native provider
installs in `~/.local/bin` and
mise/asdf shim directories are available to services as well as terminal launches.
Shell network settings are read alongside PATH; unrelated shell variables are
not copied into child environments. Discovery runs in the background, bounded to
three seconds per probe; launches use the latest completed snapshot and never
wait for a probe. An interactive shell (`-ilc`) slower than three seconds, such
as under heavy load at boot, keeps running for up to 30 seconds after the
discovery stops waiting for it. Until it finishes, the first discovery uses the
login-only (`-lc`) PATH, and later refreshes keep the last PATH. Its PATH
replaces either one as soon as it arrives. The server, daemon, and packaged
desktop app start discovery at launch; the `bb` CLI does not.

Missing-command errors and exit 127 start a background refresh, and later
launches use its result; commands are never replayed automatically because an
exit 127 can happen after an installation has already changed files. An
unavailable running Node path is re-resolved before launching a worker, and
replacement runtimes must match its native-module ABI and Electron/Node family.
Scripts with a `#!/usr/bin/env node` line run with the `node` found on PATH.
`npm` and `npx` run as found on PATH. Daemon self-update instead runs npm's
JavaScript entry point with the Node installation that owns it, which avoids
version-manager wrapper post-hooks; inside the Electron desktop runtime, bb
never substitutes its own runtime for npm.

Standalone machine bootstrap installers run before the shared runtime is
installed, so their initial Node/package acquisition remains self-contained.

## Repository worktree hooks

Commit `.bb-env-setup.sh` when a managed worktree needs repository setup.
Commit `.bb-env-teardown.sh` when bb must release external resources before it
removes that worktree. See [Worktrees, setup scripts, and teardown
scripts](worktrees.md) for the lifecycle, environment, timeout, and failure
contracts.

## Precedence

Configuration is resolved in this order:

1. Explicit launcher flags, such as `--data-dir`, `--server-port`, or
   `--server-bind-host`.
2. Persistent `bb-app config`, `bb-app env`, and client values.
3. Ambient shell environment.
4. Built-in defaults.

For the packaged app, prefer `bb-app config`, `bb-app env`, and launcher flags
over shell variables. Source-development commands still load `.env` files
(see [Source Development](#source-development)).

After `bb-app config` writes `~/.bb/config.json` or `bb-app env` writes
`~/.bb/env.json`, it asks the running local server to reload. If bb is not
running, the new values apply on the next start. If you edit either file by
hand, run `npx bb-app config refresh` to apply it to a running server.

The live reload applies the `BB_APP_URL` config key, `customModels`,
`sharedSkillRoots`, and provider env values. `BB_APP_URL` stored with
`bb-app env` instead of `bb-app config` is startup-only.

These entries are startup-only:

- `BB_APP_SURFACE`, `BB_APP_URL` (when set through `bb-app env`),
  `BB_DATA_DIR`, `BB_DEV_APP_PORT`, and `BB_EXTERNAL_URL`
- `BB_HOST_DAEMON_PORT` and `BB_INHERITED_SKILLS_ROOTS`
- `BB_LOG_LEVEL`,
  `BB_MANAGED_DEV_BUILTIN_PLUGIN_HOT_RELOAD`, `BB_MARKETPLACE_URL`,
  `BB_PERF_DIAGNOSTICS`, `BB_TELEMETRY_URL`, `BB_QUERY_PLAN_AUDIT`, and
  `BB_TELEMETRY`
- `BB_SERVER_BIND_HOST`, `BB_SERVER_PORT`, and all `BB_FF_*` feature flags

Setting or unsetting one still reloads any other pending changes, but running
processes keep their current values until a full launcher restart
(`bb-app stop && bb-app start`) or a desktop app restart. In particular,
changing or unsetting `BB_SERVER_BIND_HOST` does not close an existing
`0.0.0.0` listener until that restart. `bb-app config refresh` names any
startup-only keys present in `config.json` or `env.json`.

## Stopping A Running bb

A running `bb-app start` writes `<dataDir>/bb-app-runtime.json` (launcher
process id, server URL, version, start time, and launch mode) and removes it on
exit. Do not edit it. `npx bb-app stop` uses it to stop the bb that owns the
data directory; pass the same `--data-dir` you started with when it is not the
default `~/.bb/`. The macOS desktop app uses it to offer stopping a bb it did
not start. Both verify the recorded process is a bb launcher before signalling
it, so a stale file cannot stop an unrelated process.

## The bb Command On PATH

Settings → General → Command line has an **Install** button that installs the
bb CLI for use outside bb: it puts the `bb` command on your PATH, so you, a
script, or an agent running outside bb (such as Claude Code or Codex) can
control bb with `bb thread list` and every other CLI command. Threads in bb
already have `bb` on their PATH and need nothing. **Remove** takes it off again. Nothing changes your PATH until
you choose Install. The CLI equivalent is `bb settings cli-command` (show),
`bb settings cli-command install`, and `bb settings cli-command remove`; the
SDK methods are `system.experimental_cliCommand()`,
`system.experimental_installCliCommand()`, and
`system.experimental_removeCliCommand()`, over
`GET /api/v1/system/cli-command` and `POST .../install` and `.../remove`.

- Every start of an installed bb (`npx bb-app` or the desktop app) writes a
  small launcher to `<dataDir>/bin/bb` (`bb.cmd` on Windows). It runs the bb
  CLI of the install that started last, with that install's own Node runtime,
  so the desktop app needs no separate Node. After bb moves or updates, start
  it once to refresh the launcher. Source checkouts (`pnpm start`, `pnpm dev`)
  write no launcher and do not show the setting.
- Install acts on the computer that runs the bb server. On macOS and Linux it
  links the launcher into the first usable folder of `/opt/homebrew/bin` and
  `/usr/local/bin` (macOS only), `~/.local/bin`, and `~/bin`, preferring one
  already on your PATH. If the folder is not on your PATH, the setting says so.
  On Windows it appends `<dataDir>\bin` to your user PATH.
- bb never replaces another `bb`. If one already comes first on your PATH
  (for example a global `npm install -g bb-app` or Babashka), the setting
  names it and Install is refused with `409 cli_command_blocked`.
- A bb machine install adds its own `~/.local/bin/bb`, which runs the data
  dir's `<dataDir>/bin/bb` launcher (or the machine's npm install when the
  data dir has none). The machine install writes that launcher pointing at
  its npm install, which the daemon keeps updated, unless the data dir already
  has one. Once the data dir runs a bb server, each start points the launcher
  at that bb instead. After the server moves away,
  `bb server install-machine-service` reinstalls the machine and points the
  launcher back at the npm install. Older machine installs wrote a
  `~/.local/bin/bb` that always runs the npm install from enrollment, which
  goes stale after in-app updates. Install replaces either kind with a link
  to this bb's launcher, in the same place.
- Remove deletes only links that point at a bb launcher, or the
  `<dataDir>\bin` PATH entry on Windows.
- Machine credentials cannot install or remove the command.

`BB_CLI_LAUNCHER` is an internal path the launcher passes to its server child;
do not set it yourself.

## In-App Updates

In-app updates are on when you start bb with `npx bb-app start` (or a global
`bb-app`) or with `pnpm start` from a source checkout. bb runs under a small
update shim, so Settings → Updates and `bb updates app apply` can update bb
without a terminal. Pass `--no-in-app-updates` to turn them off: bb then starts
without the shim and Settings → Updates shows the npm upgrade command for
release installs. `--in-app-updates`, which earlier releases needed, is still
accepted and changes nothing. Source checkouts show their
Git revision, or a labeled build version when unavailable, and are never compared
with npm releases. Without the update shim, no freshness indicator is shown.
Failed checks report “Latest unknown”; release checks can be retried in the UI,
with `sdk.system.version({ force: true })`, or by rerunning `bb updates`.
`GET /api/v1/system/version` and `sdk.system.version()` expose nullable
`installKind` (`desktop`, `npm`, or `source`) and `currentCommit` fields.

- **npm installs** download the release into
  `<dataDir>/app-versions/<version>/` and restart into it. The shim runs
  whichever is newer, that install or the launched `npx` copy; `--bundled`
  always runs the launched copy. bb keeps the running and previous versions.
  Stable installs follow the `latest` dist-tag and nightly builds `nightly`.
- **Source checkouts** update only from a clean `main` that fast-forwards to
  `origin/main`; bb fast-forwards, runs `pnpm install --frozen-lockfile`,
  rebuilds, and restarts. The sidebar badges a source update once the server
  is more than 30 commits behind `origin/main`, or six hours after the oldest
  missing commit was committed. `available.behindSince` in
  `GET /api/v1/system/app-update` and `bb updates app` report that commit time.

bb does not roll back an update; a version that fails to start runs again on
the next start, and an older release may not open a database the new version
migrated. The outcome is recorded in `<dataDir>/bb-app-update.json` (do not
edit it). Only one launcher manages updates for a data directory; a second
`bb-app start` on it runs with in-app updates off. `pnpm dev`, `bb-server`, and a standalone
`bb-host-daemon` do not offer in-app updates. `BB_APP_UPDATE_MODE`,
`BB_APP_INSTALL_KIND`, `BB_APP_SOURCE_ORIGIN`, and `BB_APP_SOURCE_COMMIT` are
internal markers the launcher passes to its server child; do not set them. See
`bb guide machines` for the `bb updates` commands.

Settings → Updates shows the **Server** row for both standalone servers and servers
hosted by the desktop app. **Update** downloads the release and restarts the
server, using the hosting desktop's native updater when applicable. It asks
before interrupting running threads and checks again when the download finishes.
A separate **Desktop** row appears when the viewing desktop needs attention and
is not the desktop hosting the server. The same server update is available with
`bb updates app apply` and `sdk.system.applyAppUpdate`.

Desktop update capability is an additive `desktopUpdateSupported: true` field in
`SystemAppUpdateStatus`. The legacy `support` value remains
`{ kind: "unsupported", reason: "desktop" }`, so previously shipped clients can
still parse the response and keep their existing desktop update path. New clients
use the capability to offer the shared server controls. If an updater request
fails, confirmed support is retained and installation is blocked until a retry
succeeds. Desktop/server IPC stays within the bundled process tree and does not
change the host-daemon protocol.

## Common Keys

| Key                            | Set with                                           | When to set             | Used for                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | -------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BB_APP_URL`                   | `bb-app config`                                    | Optional for remote use | Human-facing app URL used for generated links, allowed browser origins, and the allowed DNS hostname for requests. Leave empty for local-only use. Live when set with `bb-app config`.                                                                                                                                                                                           |
| `BB_EXTERNAL_URL`              | `bb-app env`, or environment                       | Startup-only            | Internet-facing HTTPS base URL for generated public links; the fallback for `machineServerUrl`.                                                                                                                                                                                                                                                                                  |
| `BB_MARKETPLACE_URL`           | `bb-app env`, or environment                       | Startup-only testing    | Manifest URL of the reserved `bb-community` marketplace. Default `https://getbb.app/marketplace/v2/marketplace.json` (falls back to v1 on 404); a custom URL is requested without fallback. Changes only `bb-community`.                                                                                                                                                         |
| `BB_SERVER_URL`                | `bb-app config`                                    | Remote CLI/host use     | Server targeted by the standalone `bb` CLI and `host-daemon` commands on this machine. Defaults to `http://127.0.0.1:38886`. It does not change where `npx bb-app` binds. Inside bb terminals, agent shells, and automation scripts (where `BB_CLI` is set), the standalone `bb` launcher hands off to `BB_CLI` with that shell's own environment and ignores this stored value. |
| `BB_SERVER_BIND_HOST`          | `bb-app env`, environment, or `--server-bind-host` | Startup-only            | Server listener host: `127.0.0.1` (default) or `0.0.0.0`. Not a `bb-app config` key. See [Startup Flags](#startup-flags).                                                                                                                                                                                                                                                        |
| `BB_SERVER_PORT`               | `bb-app env`, environment, or `--server-port`      | Startup-only            | HTTP listener port. Defaults to `38886`.                                                                                                                                                                                                                                                                                                                                         |
| `BB_HOST_DAEMON_PORT`          | `bb-app env`, environment, or `--host-daemon-port` | Startup-only            | Local host-daemon API port. Defaults to `38887`.                                                                                                                                                                                                                                                                                                                                 |
| `BB_LOG_LEVEL`                 | `bb-app config`                                    | Startup-only debugging  | `trace`, `debug`, `info`, `warn`, `error`, or `fatal`.                                                                                                                                                                                                                                                                                                                           |
| `BB_TELEMETRY`                 | `bb-app env`, or environment                       | Startup-only            | `false` always disables anonymous usage telemetry, overriding the `telemetryEnabled` setting.                                                                                                                                                                                                                                                                                    |
| `BB_SKIP_ONBOARDING`           | Environment                                        | Startup-only            | Default false. `1` marks first-run setup completed at startup when it is not yet, so the setup screen is skipped. Settings → General can still replay it. `pnpm dev`, `pnpm start:worktree`, and `pnpm desktop:worktree` default it to `1`; an explicit `0` retains setup.                                                                                                       |
| `BB_PERF_DIAGNOSTICS`          | `bb-app env`, environment, or `--perf-diagnostics` | Startup-only            | Default false. Permits the `performanceDiagnostics` experiment; see [Experiments](#experiments).                                                                                                                                                                                                                                                                                 |
| `BB_QUERY_PLAN_AUDIT`          | Environment                                        | Startup-only debugging  | Default false. `1` logs `Slow SQLite query plan` for each query whose plan walks a large table or picks a weaker index. `pnpm dev`, `pnpm start:worktree`, and `pnpm desktop:worktree` default it to `1`. The `performanceDiagnostics` experiment also turns it on.                                                                                                              |
| `BB_CLI_ERROR_LOG`             | Environment of the `bb` process                    | Optional                | `0` stops the CLI recording failed invocations (command path, error code, no argument values) to `<dataDir>/logs/cli-errors.jsonl`. See `bb guide overview`.                                                                                                                                                                                                                     |
| `BB_ACCOUNT_POOL_PARENT_URL`   | Set automatically by a parent bb server            | Nested bb servers       | Account Pooler hub of the bb server whose thread launched this one. When present the Account Pooler plugin is enabled on first run and proxies to that parent; `bb pool parent isolate` opts out. Not a `bb-app config` key.                                                                                                                                                     |
| `BB_ACCOUNT_POOL_PARENT_TOKEN` | Set automatically by a parent bb server            | Nested bb servers       | Machine token this nested server presents to the parent hub. Both parent variables must be well formed or proxying stays off.                                                                                                                                                                                                                                                    |

BB accepts request hosts that are `localhost`, IP addresses (including LAN and
Tailscale IPs), the address of an available machine access provider (such as
the Tailscale plugin's `https://<machine>.<tailnet>.ts.net` once Serve is set
up), or the hostname in `BB_APP_URL`. For a custom DNS name or
reverse proxy, set `BB_APP_URL` (for example `https://bb.example.com`) before
connecting, including from the CLI or SDK; a matching `Host`/`Origin` or
`X-Forwarded-Host` cannot authorize an unconfigured name. A proxy can preserve
the configured host or forward to localhost. bb connect needs no additional
configuration.

## General settings

`idleProviderSessionTimeoutMinutes` (default `30`) sets how long an agent can sit idle after its last turn before every machine stops its provider process to free memory. Allowed values are `0` (ASAP), `5`, `10`, `30`, and `60`. Use Settings → Providers → Configuration → Release idle agent sessions, `bb settings general idleProviderSessionTimeoutMinutes 5`, or SDK `system.updateGeneralSettings({ ...config.generalSettings, idleProviderSessionTimeoutMinutes: 5 })`. Read `config` with `system.config()` or inspect the value with `bb settings show`. Changes apply live and on reconnect. Machines check every five minutes, so release can take up to five minutes beyond the timeout. Only restorable sessions without active, pending, or background work are eligible; threads keep their history and resume on the next message. Manual `bb thread stop` still works. This is not a memory or loaded-process limit.

Server-wide preferences, stored in the bb database and applied live to every
client. Set them in Settings, with `bb settings general <key> <value>`, or with
SDK `system.updateGeneralSettings`, which takes the full settings object (read
the current `generalSettings` and change one key). See `bb guide customization`
for the command surface.

| Key                                                                                            | Default                             | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `showDiagnosticEvents`                                                                         | `false` in all builds               | Settings → General → Privacy & diagnostics → Show diagnostic events. Shows provider environment resolution and raw provider events bb does not yet understand in the timeline. Warnings, errors, and model fallback stay visible. Hidden diagnostics do not count toward timeline event or byte limits.                                                                                                                                                                                                                                        |
| `steerActiveThreadOnEnter`                                                                     | `true`                              | Settings → General → Default thread followup behavior, when no typeahead suggestion is active. `true` ("Steer"): Enter sends to the agent during its current run and Mod+Enter queues the message until the agent stops; `false` ("Queue") swaps them. Installs with saved settings or work from before the setting were migrated once to `false`.                                                                                                                                                                                             |
| `confirmThreadArchive`                                                                         | `true`                              | Settings → General → Thread archive confirmation. `false` archives a thread and its children in the app without a confirmation popup; the toast still offers Undo. CLI and SDK archives never prompt.                                                                                                                                                                                                                                                                                                                                          |
| `confirmDesktopQuit`                                                                           | `true`                              | Settings → General → Ask before quitting. `false` quits the desktop app without asking; see [Desktop quit confirmation](#desktop-quit-confirmation).                                                                                                                                                                                                                                                                                                                                                                                           |
| `keepHistoryAfterContextClear`                                                                 | `false`                             | Settings → General → Show messages from before a context clear. When `false`, a thread's timeline, conversation outline, and message lookup start at its latest `Context cleared` boundary; `true` keeps earlier messages, which load on scroll and appear in the outline and `bb thread log --message`. Clearing always starts a fresh provider conversation and resets the context meter.                                                                                                                                                    |
| `summarizeShellCommands`                                                                       | `true`                              | Settings → General → Summarize shell commands. `true` titles a shell command that runs `ls`, `find`, `grep`, `rg`, `cat`, `head`, `tail`, `nl`, or `sed -n` with a summary such as `Searched for X`, and the row does not expand. `false` titles every shell command row with its command (`Running …`, `Ran …`), expands it to the command and its output, and counts it as a command in step summaries. Native read and search tool rows keep their titles.                                                                                  |
| `streamerMode`                                                                                 | `false`                             | Settings → General. Hides every `customModels` entry from the web and mobile pickers, `bb provider models`, and `sdk.providers.models`, for example before a screen share. Entries stay in `config.json`; a thread that names a hidden model still runs, and default model resolution keeps the full list, so a provider whose only models are custom still starts. A composer whose stored selection is hidden falls back to the provider default and records it on the next send; reselect the custom model after turning streamer mode off. |
| `allowFastServiceTier`                                                                         | `true`                              | Settings → Providers. `false` hides the service tier control and runs every new turn at the default tier, including explicit requests for another tier (`fast`, Codex `ultrafast`, or any tier a provider lists), automations, and queued messages. Completed turns and project defaults saved while off keep the default tier.                                                                                                                                                                                                                |
| `managedBranchPrefix`                                                                          | `bb/`                               | Settings → General → New branch prefix. Prefix for branches bb creates for worktrees and new checkout branches (`bb/fix-login-flow-thr_ab12cd34ef`); empty for none. At most 64 characters and must start a valid git branch name (no space or leading `-`). Existing branches and worktrees keep their names.                                                                                                                                                                                                                                 |
| `providerOrder`                                                                                | `[]`                                | Settings → Providers (move a provider up or down). JSON list of provider ids that lead the picker, such as `'["claude-code","codex"]'`; unlisted ids follow in plugin install order and unknown ids are ignored.                                                                                                                                                                                                                                                                                                                               |
| `defaultProviderId`                                                                            | `null`                              | Settings → Providers. Provider for new threads when neither caller nor project chose one; `null` means the first available provider in picker order.                                                                                                                                                                                                                                                                                                                                                                                           |
| `mutedMcpSignIns`                                                                              | `[]`                                | Settings → Providers → Muted sign-in notices, and Don't remind me again on the notice. JSON list of `{"providerId","server"}`; bb drops the "needs you to sign in again" notice for those MCP servers in every thread, until the entry is removed.                                                                                                                                                                                                                                                                                             |
| `telemetryEnabled`                                                                             | `true`                              | Settings → General → Privacy & diagnostics → Share anonymous usage data. Takes effect immediately; `BB_TELEMETRY=false` overrides it.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `earlyAdopter`                                                                                 | `false`                             | Settings → Experiments → Become an early adopter. Turns on experiments marked Early adopter unless you set them yourself; see [Experiments](#experiments).                                                                                                                                                                                                                                                                                                                                                                                     |
| `machineServerUrl`, `serverAccessOrder`, `localNetworkEnabled`, `machineGitCredentialsEnabled` | See [Multi-machine](#multi-machine) | Machine access and credential forwarding.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

**Terminal clipboard.** Settings → General → Terminals → Copy on select
(`terminalCopyOnSelect`, default `true`) copies completed terminal selections
exactly and shows a "Selection copied" notification. Selections in messages,
files, and prompt editors are unchanged. Disable it with
`bb settings general terminalCopyOnSelect off` or SDK
`system.updateGeneralSettings`, preserving the other general settings.
The server persists it across windows and restarts; older clients that omit it
preserve the saved value. Explicit Copy/Paste remain available when it is off.
On Linux browsers with native primary-selection support, middle-click focuses
the terminal and pastes the primary selection independently of this setting.
Unsupported browsers never substitute unrelated regular clipboard contents.

Older clients that omit `keepHistoryAfterContextClear`,
`summarizeShellCommands`, `earlyAdopter`, or `mutedMcpSignIns` preserve the
saved value. The
former Show Git changes and Commit button switch is now
[plugin settings](#git-and-github-pr-status-plugins), and the general-settings
API rejects an update that still sends `showGitChanges`. For older SDK callers, the
general-settings API still accepts and returns `showUnhandledProviderEvents` as
a deprecated alias of `showDiagnosticEvents`, and an existing value is
preserved; when a read-modify-write payload contains conflicting values, the one
changed from the saved setting wins. Codex memory and native subagents live on
the Codex provider plugin; Claude Code's options are under
[Claude Code provider](#claude-code-provider).

**Composer keys.** The prompt box uses plain-text editing; Markdown delimiters
stay visible. Outside an open typeahead menu, Shift+Enter inserts a newline. On
coarse-pointer touch devices, the software-keyboard Return inserts a newline
and the submit button sends; iPadOS WebKit keeps the Enter and Command+Enter
shortcuts for a connected Magic Keyboard.

**Completed turn display.** The "Collapse finished turns" switches in Settings
→ Providers store `providerCompletedTurnDisplay`, a map of provider id to
`collapse` (finished work folds into one "Worked for" row and the final answer
stays visible) or `flat` (every step stays visible, as while the turn ran). A
provider without an entry uses its registration's `completedTurnDisplay`
default: Claude Code is `flat`, other first-party providers `collapse`. It
applies to existing threads, the outline, and `bb thread log`. Set it with
`bb settings completed-turns <provider-id> <collapse|flat|default>`, where
`default` removes the entry; `bb settings completed-turns` lists every
provider's current display.

**Setup guide.** A new install opens a first-run setup guide (connect an agent,
add projects, pick plugins, set up devices). `onboardingCompletedAt` records
when it was finished or skipped; `bb settings replay-onboarding`, or Settings →
General → Setup guide, clears it so the guide shows again. The projects step
lists what `bb project discover` and
`bb.sdk.hosts.experimental_discoverRepos({ hostId })` return.
Every install gets the same guide. `GET /api/v1/system/setup-guide` stays for
older apps and always returns `{ "variant": "new" }`.

**Anonymous usage telemetry.** The server batches events to
`BB_TELEMETRY_URL` (default `https://getbb.app/api/telemetry/v1/batch`, bb's
telemetry Worker in `apps/telemetry`), about once a minute and at shutdown. The
Worker checks each batch, adds approximate location (country, region, city)
from Cloudflare without passing on the IP address, and forwards it to PostHog
with `$process_person_profile: false`, so PostHog keeps no person profile for
an install. It also writes every event to bb's own ClickHouse database
(`apps/telemetry/db`). Batches carry a random install id, app version, install kind,
platform, OS release, architecture, and Node version. The id lives in
`telemetry-id-v2` in the data directory; the older `telemetry-id` is no longer
read. Unsent telemetry waits in `telemetry-outbox.json` in the data directory
(not `bb.db`) and is sent on the next start; opting out deletes it.
Threads and messages are recorded twice. They are counted, and the counts go
out as `usage_counts` events, one per period, provider, and initiator, with
`threads_created`, `messages_sent`, `period` (the bucket length, now `day`), and
`period_start` (UTC). A period is sent once it is over, or at shutdown for the
period so far. Each one is also sent with the next batch as its own
`thread_created` or `user_message_sent` event, with `provider`, `initiator`,
`is_child_thread`, and for a message `message_source` (`thread_create`,
`thread_send`, or `queued_message`): no thread id, title, or content. The
Worker keeps these two events out of PostHog, which gets only the counts, and
writes them to ClickHouse. When more than 1,000 events are waiting to be sent,
the oldest of these two is dropped first; the counts still include it.
The server sends events such as `app_started`, `telemetry_disabled`, and
`plugin_installed`. The app reports setup-guide and
first-send events through `POST /api/v1/system/telemetry/events`
(`sdk.system.experimental_recordTelemetryEvent`), such as `onboarding_started`,
`onboarding_step_reached`, `onboarding_step_completed`,
`onboarding_step_skipped`, `onboarding_finished`, `onboarding_agent_state`,
`onboarding_sign_in`, `onboarding_left`, `onboarding_error`, `new_thread_submit` (failed
submits only),
`plugin_creation_started` (no properties; sent when you choose New plugin in
the app or run `bb plugin new`, so it records intent, not a finished plugin),
and `release_notes_opened` from Settings → Updates (`view` `inline` when the
notes open under the bb row, `web` for the full notes on getbb.app).
`onboarding_operation` records setup-guide work by `operation`: `import`
(selected repos imported together, or one folder added through "Add a folder
that isn't listed", with `item_count` 1), `remote_access` (`started` when
getbb.app sign-in starts, a pairing code is submitted, or Turn on is pressed,
not when the bb connect panel is merely opened), and `add_machine` (`started`
when the machine setup command is shown). Continue on the projects
step counts as completed only when a project was selected or added during the
guide (by either route), and Continue on the plugins step only when a featured
plugin is on; otherwise each counts as skipped.
`onboarding_exposed` (`entry` `first_run` or `replay`) marks the setup guide
being shown.
`onboarding_operation` records a setup-guide action's `started`,
`succeeded`, or `failed` outcome with counts only. A Projects step `scan` records nothing after the guide's first
successful scan, such as the rescan after an import, and adds `timed_out`
(true when the repo scan ran
out of time and the list may be partial) and `unreadable_count` (how many
folders the scan was not allowed to open, such as macOS Documents or Desktop;
never their paths). A failed Projects `import` reports `item_count` (repos
selected) and `succeeded_count` (imported before the failure). Plugins step
`install` (a featured plugin that wasn't installed yet), `enable`, and
`disable` carry the plugin's public id in `resource_id`; `install` succeeds or
fails when its install job finishes, not when the request is accepted, even
if the guide moved to another step meanwhile; a cancelled install job records
no outcome. `load` records `succeeded` the first time the Agent step's agent
states or the Plugins step's catalog load, with `duration_ms` (time from the
step first opening to the data arriving), and `failed` the first time they
fail to load before any data arrives, each at most once per step per guide (a
failed background refresh after the data loaded is not a load failure); the Agent
step also fails with `timed_out` when no agent's own check has answered after 10
seconds. An agent whose check fails shows its own Retry, which rechecks only
that agent; when every check fails, one Retry rechecks just those agents.
`finish` records only `failed`,
with the step the guide closed from, when saving that setup was finished
fails. Every `failed` outcome except `remote_access` adds `failure_reason`:
`no_host` (no computer was available: once per guide for `scan` and agent
`load`), `host_unavailable`, `timed_out`,
`not_found`, `permission`, `command_failed` (the agent install command, plugin
install job, or new machine's setup ran and failed), or `other`. A failed
`remote_access` adds `failure_stage`: `sign_in` (getbb.app sign-in couldn't
start or ended denied, expired, or failed), `pairing` (a pairing code was
rejected), or `turn_on` (turning remote access on failed); a retry after a
failure records a new `started`. A failed `sign_in` or `pairing` stage also
adds `failure_detail`: `denied`, `expired`, `login_failed`, `rate_limited`,
`service_unavailable`, `account_unavailable`, or `network` for sign-in, and
the rejected code's reason (`invalid_code`, `expired_code`, `already_used`,
`network`, `unauthorized`, `profile_unavailable`, `superseded`, or
`account_unavailable`) for pairing; anything else is `other`. An agent
`install` or `update` that fails with `command_failed` adds `failure_detail`,
classified on this computer from the install's output, and `exit_code` when
the command exited: `not_found` (the installer or a command it needs is
missing), `permission`, `network`, `disk_full`, `npm_error`,
`verification_failed` (the command exited 0 but the agent still isn't
installed or updated), `unavailable` (the install is no longer offered),
`in_progress` (another agent install was running), `signal`, `exit_nonzero`,
or `other`. Only the class and the number are sent, never the output, paths,
or messages. `add_machine` can fail before `started` when the setup command
couldn't be prepared.
`onboarding_left` (`step`, the step on screen, and `entry`) is sent at most
once per guide, in either guide, when the page unloads (the browser's
`pagehide`: closing the tab or window, reloading, or navigating away) while the
guide is open and before `onboarding_finished`; switching tabs or apps doesn't
count. It goes as a keepalive request so it survives the unload. In the
desktop app, closing the window sends it, but quitting the app while a guide
is open may not when the app runs its own bb server, which stops before the
window unloads.
`onboarding_error` (`step`, the step on screen, `entry`, and `kind`) is sent
while a guide is open, in either guide, when the app hits an error: `render`
(the guide itself crashed and the app showed its error screen), `uncaught` (an
uncaught error anywhere in the app window), or `unhandled_rejection` (an
unhandled promise rejection). It is sent at most once per `kind` and step and
at most five times per guide, and carries no error message, stack, or file
name. Crashes of the desktop app's main process, the bb server, or a machine's
host daemon aren't reported.
A failed `new_thread_submit` adds `failure_reason` (`host_unavailable`,
`timed_out`, `not_found`, `permission`, or `other`), from the same mapping as
setup-guide failures; `started` and `accepted` carry no reason.
`onboarding_agent_state` (`agent_installed` and `agent_ready`, each `null`
when unknown) also carries `agent_statuses`, an object from each shipped
agent's public id the host reports (such as `claude-code` or `codex`) to its
status: `ready`, `not_installed`, `unauthenticated`, `expired`,
`unsupported_version`, or `unknown`. Custom agents are left out, and
`agent_statuses` is absent when the agent states fail to load. It is sent
again only when one of these values changes.
`onboarding_sign_in` carries the agent's public id in `resource_id`
(custom agents report `other`, as agent installs do). A `failed` sign-in adds
`failure_reason`: `command_failed` (the sign-in command exited non-zero, with
`failure_detail` `not_found` for exit 127, `permission` for 126, `signal` when
killed, or `exit_nonzero`, plus `exit_code`; or the agent reported the
sign-in failed, with `failure_detail` `login_failed`), `no_host`, `not_found`
(the agent's state wasn't loaded), or `unsupported`
(the agent has no sign-in command) when it couldn't start, and
`host_unavailable`, `timed_out`, `not_found`, `permission`, or `other` when
its terminal couldn't be created. A sign-in that couldn't start records only
`failed`, without `started`.
`bb plugin new` sends `plugin_creation_started` with `app_surface` `api`, skips
it inside a bb agent thread (so an agent acting on New plugin isn't counted
twice), and skips it silently when no bb server answers within 2 seconds. The
route accepts only allow-listed events and values, plus a
`release_version` of digits and dots (such as `0.47.0`): no custom provider ids,
account details, prompts, release-note text, project or file names, terminal
output, error messages, or session ids. Sign-in `exited` means the command exited before
readiness was observed, not that authentication succeeded.
By default (`BB_FF_INITIATOR_TELEMETRY=false` turns it off), `usage_counts` events are also split by
`initiator`: `user`, `agent`, `automation` (started by the automations
plugin), `plugin` (any other plugin), or `system` (bb's own retries and follow-ups). Sends from a plugin carry its ID (the plugin SDK adds `originPluginId`), so automation
runs into an existing thread report `automation`. `bb thread spawn` run inside a thread
sends that thread as `senderThreadId`; the new thread reports `agent` when the sender has a
turn running, and `user` otherwise.

Resume interrupted threads after a restart is available in Settings → General (default off). Toggle it with `bb settings general resumeThreadsAfterRestart true` or `false`, or through the SDK’s `system.updateGeneralSettings`. Existing experiment opt-ins are preserved.

- `resumeThreadsAfterRestart` resumes threads a
  restart cut off. When a machine's daemon comes back as a new process (bb
  quit, crashed, or updated, or the machine restarted), the server marks the
  turns it was running as interrupted (`host-daemon-restarted`) and the
  background tasks it was tracking as stopped, as before, and then queues a
  retry with reason "bb restarted", scheduled 5 seconds out (the queue sweep
  sends it on its next pass after that), for:
  - each running turn it cut off;
  - each idle thread with background work the restart stopped, such as a
    background command its agent was waiting on (the retry re-runs the
    thread's latest turn).

  The retry is the same row as `bb thread retry`, titled "Resume after bb
  restarted" in the app's queue and in `bb thread queue list`. When the provider had
  accepted the turn's input, it sends an agent-only message instead of
  "Please continue.": it says bb restarted, names the command the turn was
  running and any background work the restart stopped (command and
  description, one per line when there are several, up to ten), says the
  restart, not the user, cut them off, and asks the agent to check their
  effects before continuing or rerunning them. Otherwise it sends the original input. A message you send
  (or Send now) before it goes out overtakes it. Turns stopped by the user,
  threads waiting on a question or approval, and archived threads are not
  resumed, and a turn is not retried again once its retry chain reaches
  attempt 4 (three restarts in a row). A child thread that resumes does not notify its parent
  that it was interrupted; the parent hears when the child finishes.
  `bb thread wait` keeps waiting on a thread whose resume is queued.
  Updating bb counts as a restart, so threads that Update now (or
  `bb updates app apply --yes`) cuts resume after the update. With the
  setting on, the Update now dialog, the CLI prompt, and the
  `threads_running` error say "Updating restarts bb, and they resume after
  the update" instead of "interrupts them".
  The setting also makes every queued retry, including `bb thread retry` and
  provider-retry ones, go first: a new retry row is placed at the front of the
  thread's queue, and while a live retry (not Not sent, not exhausted) is
  queued, the queue does not automatically send the thread's other rows; one
  that comes up is re-queued as `thread-busy` and sends after the retry's turn
  ends. That is what keeps messages queued or steered while the daemon was down
  behind the resume. Without the experiment, a `--send-at` message or a row a
  plugin releases can go out ahead of a retry scheduled for later (for example
  a provider-retry row waiting hours for a subscription window) and overtake
  it; with it, those rows wait for the retry.

## AI services

Thread titles (and the branch names built from them), commit messages, and
voice transcripts come from AI services that plugins register. Each task
(`thread-title`, `commit-message`, `voice`) is `automatic` (default), `off`,
or a service id; set it in Settings → AI services or with
`bb settings ai-services set <task> <value> [--plugin <plugin-id>]` (see
`bb guide customization`). Automatic tries bb cloud (the `bb-ai` plugin, for a
signed-in bb account) first, then every other registered service supporting
the task in lexicographic order of plugin id and service id; unavailable
services and failed requests fall through. A picked service is used alone; if
it fails, titles fall back to the start of the prompt and commits to
`bb: automated commit`. `bb ai off|on` turns bb cloud off and on; see the
`bb-cloud-ai` skill.

The removed `BB_INFERENCE`, `BB_INFERENCE_FALLBACK`, and `BB_TRANSCRIPTION`
keys are ignored with a warning in `~/.bb/config.json`, and `bb-app config set`
refuses them.

bb accepts voice recordings up to 25 MB; a service may set a lower limit, and
Codex transcribes up to 20 MB and bb cloud up to 10 MB. With a ChatGPT
subscription login, Codex transcription can be blocked by Cloudflare bot
protection on some networks; run `codex login --with-api-key` on the primary
machine or pick another voice service.

Open microphone preferences by right-clicking the composer microphone, pressing
Shift+F10 while it is focused, or clicking the Microphone control in Settings →
Voice Input; desktop uses an anchored popover and mobile a drawer. Preferences
are available only while idle; the recording row contains only cancel, stop,
and send. Opening preferences starts a local microphone preview with the
recording waveform and a list of inputs; the preview is not saved or
transcribed, and closing preferences releases it.

The microphone preference is client-local: localStorage
`bb.voiceInput.audioInputDeviceId` holds the selected browser `MediaDevices`
device id. Select System default to follow system microphone changes; the
choice does not change which service transcribes. Recording tries the
preferred device, then the system default, then other available inputs for
missing or unreadable devices; permission denials do not trigger fallback. A
disconnect during recording switches the input into the same recorder,
preserving audio captured before the disconnect. A reconnected preferred
microphone is used again from the next recording; it does not interrupt the
current fallback recording.

A missing preferred microphone alone does not block recording or show a
warning. Capture failures, interrupted input, or no available inputs after
access was granted show a decorative warning badge on the idle microphone;
clicking it then opens preferences. During capture, five seconds of
near-silent audio produces a warning in the open preview or an accessible
status in the recording row. Silence warnings clear when audio returns and
never stop recording or switch microphones automatically.

## Themes

`bb theme` controls CSS-variable overrides for the app palette and typography
(see `bb guide customization`). Custom themes live at
`<bb-data-dir>/theme/<name>/theme.css`, with optional `pierre-dark.json` and
`pierre-light.json` code themes.

The typography tokens are mode-independent and belong in the `:root, .light`
block:

- `--font-sans` controls app UI and body text.
- `--font-mono` controls code blocks, diffs, file paths, and previews.
- `--font-serif` controls serif prose.
- `--font-terminal` controls the integrated terminal's font family.

Always end font stacks with a generic fallback such as `sans-serif` or
`monospace`. The complete theme token reference is in the bb-cli skill's
`references/theming.md`.

## Keyboard Shortcuts

Settings → Keyboard, `bb settings keyboard set|reset`, and SDK
`system.updateKeyboardSettings` store per-command overrides in the server
database, applied live to every window, including desktop menu accelerators.
Reset removes an override so future releases can update the default; `disabled`
unbinds a command. Overrides may be scoped to `mac`, `windows`, or `linux`. Plugin
commands bind as `plugin:<plugin-id>/<command-id>`. See
`bb guide customization` for scoping and plugin-binding rules.

A focused terminal keeps the keys a shell reads: keys without Ctrl, Alt or
Cmd (Escape, Enter, arrows, typing) and plain Ctrl+letter, Ctrl+Space, Ctrl+[,
Ctrl+], Ctrl+\ and Ctrl+/, such as Ctrl+C, Ctrl+D, Ctrl+R and Ctrl+W. Those keys
reach the shell even when a command is bound to them, so on Windows and Linux
`Mod+K`, `Mod+W` and `Mod+J` go to the shell while a terminal has focus. Every
other bound shortcut, including function keys and Ctrl+Shift, Alt or Cmd
chords, runs its command from the terminal.

`showKeyboardHints` (default `true`; `bb settings keyboard hints <true|false>`)
shows delayed shortcut badges while the modifier is held; shortcuts work
either way.

`Mod` means Command on macOS and Control on Windows/Linux. Numbered thread and
pane shortcuts follow Slack's browser-safe convention: web uses
`Control+1…9` on macOS and `Ctrl+Shift+1…9` on Windows/Linux, while desktop
uses `Mod+1…9`. The web aliases leave native browser `Mod+1…9` tab switching
untouched. Previous and next thread use `Mod+Shift+[/]` on desktop and
`Control+Shift+[/]` on the web; they follow the sidebar order.

`history.back` / `history.forward` (Go back / Go forward) do the same thing
as the sidebar's back and forward arrows: they move through the pages opened
in the current window, like browser history. They use `Mod+[` / `Mod+]` on
desktop and the web; in the browser, bb handles the key instead of the
browser's own Back while it has somewhere to go. At either end the desktop app
does nothing, while the web app leaves the key to the browser's own Back or
Forward. The commands appear in the command palette only when there is
somewhere to go, and they don't run while the in-app browser has focus.
Hovering an arrow shows its current shortcut.

On macOS, `panel.previousTab` / `panel.nextTab` default to
`Command+Control+ArrowLeft/Right` (cycling visible right-panel tabs and each
pane's New tab button), `panel.previousNewTabItem` / `panel.nextNewTabItem`
to `Command+Control+ArrowUp/Down` (on a New tab page), and
`pane.focus.left|right|up|down` to `Command+Control+Shift+Arrow…` (spatial
chat-pane focus). These start unassigned on Windows/Linux to preserve native
Control-arrow editing. `pane.focus.previous` / `pane.focus.next` and
`panel.fullScreen.toggle` start unassigned.

`thread.rename`, `thread.archive`, `thread.markRead`, and `thread.pin` start
unassigned and act on the focused pane's open thread; Mark read and Pin toggle
like the matching thread menu item.

| Area               | Command                                      | Default                     | Availability             |
| ------------------ | -------------------------------------------- | --------------------------- | ------------------------ |
| Palette            | Quick palette                                | `Mod+Shift+P`               | All clients              |
| Window             | Back to app (from Settings, Plugins, Skills) | `Escape`                    | All clients              |
| Threads            | New thread                                   | `Mod+N` / `Mod+Shift+O`     | Desktop / web            |
| Threads            | Search threads                               | `Mod+K`                     | All clients              |
| Threads            | Rename focused thread                        | Unassigned                  | Thread view              |
| Threads            | Archive focused thread                       | Unassigned                  | Thread view              |
| Threads            | Mark focused thread read or unread           | Unassigned                  | Thread view              |
| Threads            | Pin or unpin focused thread                  | Unassigned                  | Thread view              |
| Threads            | Previous / next thread                       | Surface defaults above      | Desktop / web            |
| Threads            | Open visible thread 1–9                      | Platform defaults above     | Web / desktop            |
| Layout             | Previous / next chat pane                    | Unassigned                  | While split              |
| Layout             | Focus chat pane 1–8                          | Platform defaults above     | Split (web / desktop)    |
| Layout             | Maximize / restore chat pane                 | `Mod+Shift+E`               | While split              |
| Layout             | Close focused chat pane                      | `Mod+Shift+X`               | While split              |
| Layout             | Toggle sidebar                               | `Mod+\`                     | All clients              |
| Window             | New window                                   | `Mod+Shift+N`               | Desktop                  |
| Window             | Find in window                               | `Mod+F`                     | Desktop                  |
| Window             | Settings                                     | `Mod+,`                     | All clients              |
| Window             | Search settings                              | `/`                         | Settings page            |
| Window             | Open data directory                          | Unassigned                  | Desktop                  |
| Window             | Open local logs                              | Unassigned                  | Desktop                  |
| Window             | Show all notifications                       | Unassigned                  | All clients              |
| Plugins            | Turn plugin safe mode on / off               | Unassigned                  | All clients              |
| Panel              | New tab / close tab / toggle                 | `Mod+T` / `Mod+W` / `Mod+J` | All clients              |
| Panel              | Reopen closed tab                            | `Mod+Shift+T`               | Desktop                  |
| Files and terminal | Quick open file / toggle diff                | `Mod+P` / `Mod+D`           | All clients              |
| Files and terminal | Open terminal                                | `Mod+Shift+Enter`           | All clients              |
| Terminal           | Find in scrollback                           | `Cmd+F` / `Ctrl+Shift+F`    | Terminal focus           |
| Files and terminal | Open in preferred app                        | `Mod+O`                     | All clients              |
| Composer           | Focus composer                               | `Mod+Shift+C`               | All clients              |
| Composer           | Toggle model picker                          | `Mod+Shift+M`               | All clients              |
| Composer           | Cycle model forward / backward               | `Alt+M` / `Alt+Shift+M`     | All clients              |
| Composer           | Cycle provider forward / backward            | `Alt+P` / `Alt+Shift+P`     | All clients              |
| Composer           | Cycle reasoning effort forward / backward    | `Alt+T` / `Alt+Shift+T`     | All clients              |
| Browser            | Focus location / reload / find in page       | `Mod+L` / `Mod+R` / `Mod+F` | Desktop embedded browser |
| Questions          | Choose visible answer 1–9                    | `1` … `9`                   | While a question is open |
| Questions          | Next question or submit answers              | `Mod+Enter`                 | While a question is open |
| Questions          | Previous / next question                     | `ArrowLeft` / `ArrowRight`  | Focus in a question card |
| Questions          | Cancel question                              | `Mod+.`                     | While a question is open |

Question shortcuts act on the open question card in the focused pane. They
skip text fields outside the card, so the composer keeps its own keys;
`Mod+Enter` and `Mod+.` also work from the card's own answer field, where
`Enter` goes to the next question or submits and `Shift+Enter` adds a line.
Previous / next need focus in the card, outside its answer field.

`settings.search` (`/`) focuses the Settings search field. Like a plugin's
page command, it works only on its own page and never while focus is in a
field, an editor or a menu, so it can be rebound to another bare key. Page
commands on different pages never conflict with each other.

Cycle shortcuts act only from the active composer or an open picker; other
editable controls keep their Option-composed input. Reasoning cycles through
the current model's supported efforts from low to high.

## Client SSH Targets

`~/.bb/client.json` is local to the machine showing the UI; the remote server
does not read it. It maps a server and work host to an SSH target (the value
that works after `ssh`, such as `devbox`, `user@devbox`, or a `Host` entry in
`~/.ssh/config`) so the local helper can open remote paths in local editors and
terminals. Without a helper, local editor actions are unavailable.

```bash
npx bb-app client ssh-target set https://bb.example.test devbox --host-id host_abc
npx bb-app client ssh-target list
npx bb-app client ssh-target remove https://bb.example.test --host-id host_abc
```

Use `--host-id` (from `bb machine list`) when the server has more than one
machine. Without it, `set` auto-selects the single machine and `remove` removes
every mapping for that server.

```json
{
  "servers": {
    "https://bb.example.test": {
      "hosts": {
        "host_abc": {
          "sshAuthority": "devbox"
        }
      }
    }
  }
}
```

## Provider availability

The core `disabledProviderIds` list disables individual providers by id. Change
it from a provider row's menu in Settings → Providers, `bb provider
disable|enable <id>`, or `sdk.providers.setEnabled`; a general-settings save
cannot change it. A disabled provider is hidden from pickers and
`bb provider list`, and new turns, sessions, queued messages, and automations
on it are rejected; its plugin, sibling providers, CLI, and threads are kept.
Enable removes the id, restoring automatic discovery, and enables the
supplying plugin if needed. Uninstalling a plugin forgets its providers'
disabled state. See `bb guide providers`.

## Custom ACP Agents

Add your own ACP agent through the ACP providers plugin's `customAgents`
setting, a JSON array, in Settings → Plugins → ACP providers or:

```bash
bb plugin config provider-acp set customAgents '[
  {"id": "amp", "displayName": "Amp", "command": "amp", "args": ["acp"]}
]'
```

Each entry needs `id` (lowercase letters, digits, and dashes), `displayName`,
and `command`. bb derives the provider id `acp-<id>`, which never changes once
a thread has used it. `grok` is reserved; an entry with an id bb lists only
where the agent is installed (`opencode`, `omp`, `hermes-agent`,
`antigravity`, `fx`)
replaces the shipped agent and keeps its `nativeSkillRoots` unless it sets its
own. Optional fields: `args`, `env`, `cwd`, `modelCli` (CLI model listing and
selection), `reasoningCli` (launch-time reasoning flags), `nativeReasoning`
(ACP `session/set_config_option` reasoning), `nativeSkillRoots`
(`{"user": [...], "project": [...]}` relative paths; an entry is a path or
`{"path": ..., "recursive": true, "ancestors": true}`), `permissionCli`
(permission-mode launch flags, see below), `supportsManualCompaction` (bb hides
`/compact` otherwise), `providerUsage`, and `dialect` (`grok`, `opencode`,
`omp`, `fx`, or `antigravity`).

`permissionCli` sets the launch flags for each permission mode: `full` for the
`full` mode and `workspaceWrite` for the `accept-edits` mode. bb puts the flags
for the thread's mode after the first `insertAfterArgs` entries of `args`. The
default is `0`, which puts the flags before all `args`. When `command` is a
shell that runs a script, the flags must come after the script. Set
`insertAfterArgs` to the length of `args`, so that the flags arrive in `"$@"`:

```json
{
  "id": "my-agent",
  "displayName": "My agent",
  "command": "/bin/sh",
  "args": ["-c", "exec my-agent acp \"$@\"", "my-agent"],
  "permissionCli": {
    "full": ["--dangerously-skip-permissions"],
    "insertAfterArgs": 3
  }
}
```

If `insertAfterArgs` is `0` here, the shell reads the flag as its own option,
rejects it, and exits before the agent starts.

`insertAfterArgs` moves only the `permissionCli` flags. bb puts the
`modelCli` and `reasoningCli` flags before all `args`, so do not set them on a
shell wrapper. A value larger than the length of `args` puts the flags after
all `args`.

Changes apply immediately, with no restart. A custom agent's command is local
code execution and only works with a co-located daemon. The `customAcpAgents`
key in `config.json` is no longer read. Known agents, OpenCode launch settings,
OpenCode Go usage, and Antigravity usage are covered by the `acp-provider` skill.

Every ACP agent, shipped or custom, also receives the MCP servers declared in
the thread folder's `.mcp.json` at session start, next to bb's own `bb-bridge`
server; see the `acp-provider` skill for expansion and transport rules.

Agents from the official ACP registry can be added in the same settings
section or with `bb acp registry`, `bb acp add <agent-id>`, and
`bb acp remove <agent-id>`. An added agent is a `customAgents` entry running
the registry's `npx` or `uvx` package on the thread's host.

## Custom Models

Register extra picker models with top-level `customModels` in
`~/.bb/config.json`, for a model the provider accepts but does not list. There
is no set/unset CLI: edit the JSON, then run `npx bb-app config refresh` or
restart bb. `bb-app config list` prints the entries.

```json
{
  "customModels": [
    { "providerId": "claude-code", "model": "claude-example-preview" },
    {
      "providerId": "acp-my-agent",
      "model": "my-proxy/my-model",
      "displayName": "My Proxy Model"
    }
  ]
}
```

`providerId` accepts `codex`, `claude-code`, `pi`, or any `acp-*` provider
id. `displayName` is optional. bb skips an invalid entry with
a warning. Entries appear after the provider's own catalog in the model picker
and `bb provider models`; the provider catalog wins on an id collision, and
`streamerMode` hides them. An entry only makes the id selectable:
`claude-code` and `codex` accept unlisted ids, an ACP agent can reject one at
session start, and OpenCode rejects ids outside its own catalog, so add
OpenCode models (and default agents) to the OpenCode config instead.

## Agent Instructions

bb appends user-level and folder-level instructions to every
provider-backed thread's system prompt when a provider session starts:

- `<dataDir>/AGENTS.md` for defaults across projects.
- `<folder>/.bb/AGENTS.md` for repo-specific guidance.

When both exist, the data-dir file comes first. An empty or whitespace-only
file is treated as absent. bb injects these itself, so they apply to every
provider; provider-native files such as a repo-root `AGENTS.md` or `CLAUDE.md`
remain separate. See `bb guide agent-configuration`.

## Skills

User-level skills live under `<dataDir>/skills/<name>/SKILL.md` (usually
`~/.bb/skills`). Project skills live under
`<folder>/.bb/skills/<name>/SKILL.md`. Enabled plugins contribute
`skills/<name>/SKILL.md` (relocatable with the manifest's `bb.skills` field).
Project skills override user skills, which override plugin skills, by name.

All skill discovery uses the shared skills index. User roots, skill directories,
and `SKILL.md` entries may be symlinks. Project skills and Markdown commands may
follow links only within their folder (or the repository boundary for an
ancestor root). Traversal resolves real paths and stops cycles. Each recursive
skill root reads at most 1,000 folders and each command root at most 1,000
entries; files inside skill folders do not count. Supporting files in an
injected skill tree must remain ordinary files and directories; linking the root
or `SKILL.md` is supported.

`bb skill list`, the SDK, and the Skills page collapse registrations that share a
name and identical `SKILL.md` bytes, preferring provider-neutral and user-wide
registrations. Different contents with the same name, and identical contents under
different names, remain distinct. Previously issued registration IDs still address
their original registration. Linked registrations are read-only in bb. Runtime
catalogs collapse skills with the same name and identical trees, and Claude Code
omits injected copies already visible under the same name in its native user or
project roots. Selected Codex skills are sent as structured skill inputs with the
path from Codex's active catalog, matched by catalog name or skill directory name,
for both starting and steering a turn; a selected skill missing from that
catalog is sent as plain text only.

Top-level `sharedSkillRoots` in `~/.bb/config.json` adds one provider-neutral
skill collection: `{"user": [...], "project": [...]}` relative paths, resolved
from the home directory and the thread's folder. bb indexes them read-only and
injects selected skills into every provider; bb user and project skills win on
a name collision. Apply edits with `npx bb-app config refresh`.

bb also indexes each provider's native skill roots for that provider's `/`
menu, the Skills page, and `bb skill list`. The shipped provider plugins
declare:

| Provider     | User roots                                                                                                                                    | Project roots                                                                                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Codex        | `~/.agents/skills`, `$CODEX_HOME/skills`                                                                                                      | `.agents/skills` from the repository root to the current directory, plus `.codex/skills`                                                                                                         |
| Claude Code  | `$CLAUDE_CONFIG_DIR/skills` or `~/.claude/skills`, plus enabled plugin skills                                                                 | `.claude/skills` from the repository root to the current directory, plus enabled plugin skills                                                                                                   |
| Pi           | `~/.pi/agent/skills`, `~/.agents/skills`                                                                                                      | `.pi/skills` in the thread's folder; `.agents/skills` from the repository root to the current directory                                                                                          |
| OpenCode     | `~/.config/opencode/skills`, `~/.claude/skills`, `~/.agents/skills`                                                                           | `.opencode/skills`, `.claude/skills`, and `.agents/skills` from the repository root to the current directory                                                                                     |
| omp          | The active `~/.omp/.../agent` roots and supported Pi, Agents, Claude, Codex, and OpenCode roots                                               | `.omp/skills` and the supported compatibility roots from the repository root to the current directory                                                                                            |
| Grok Build   | `$GROK_HOME/skills` or `~/.grok/skills`, plus `~/.agents/skills`, `~/.claude/skills`, `~/.cursor/skills`                                      | The same four roots from the repository root to the current directory                                                                                                                            |
| Hermes Agent | `$HERMES_HOME/skills` or `~/.hermes/skills`                                                                                                   | None                                                                                                                                                                                             |
| Antigravity  | `~/.gemini/config/skills`, `~/.gemini/skills`, `~/.agents/skills`                                                                             | `.agents/skills` and `.agent/skills` from the repository root to the current directory                                                                                                           |
| fx           | `$FX_HOME/skills` or `~/.fx/skills`, `~/.agents/skills`, `~/.claude/skills`, `~/.claw/skills`, `~/.codex/skills`, `~/.config/opencode/skills` | `.fx/skills`, `skills`, `.agents/skills`, `.claude/skills`, `.claw/skills`, `.codex/skills`, `.opencode/skills` in every folder from the current directory up to home, or up to `/` outside home |

OpenCode also uses `$OPENCODE_CONFIG_DIR/skills`. Pi and omp use
`$PI_CODING_AGENT_DIR`; omp selects its profile with `$OMP_PROFILE` or
`$PI_PROFILE`. Grok Build and Hermes roots are scanned recursively, and Pi finds
skills at any depth under its roots. Pi settings
and packages, omp's `skills.customDirectories`, Hermes' `skills.external_dirs`,
and Grok's `[skills].paths` in `config.toml` add paths; Grok also reads enabled
Grok and Claude-compatible plugin skills.

Only providers that are enabled and installed on the host are indexed, the
same set `bb provider list` shows. Each listed skill's `providers` names every
one of them that reads its file. Several providers can read the same file, for
example one under `~/.agents/skills` or `~/.claude/skills`, or a Claude Code
plugin skill that Grok also loads. The Skills page lists such a skill once as
Shared, and under each of those providers in the Provider filter; `bb skill
list` prints `shared`. bb skills and configured shared roots have an empty
`providers` list and are listed as bb.

## Multi-machine

Multi-machine execution lets this server dispatch work to host daemons on
other machines; it is independent of browser access (Tailscale, bb connect).
Add, rename, and remove machines in Settings → Machines; see
`bb guide machines` for the CLI.

**Permission ceiling.** Each machine has `maxPermissionMode` (default `full`).
Every thread on that machine is resolved down to the ceiling, and a provider
that supports no mode under it is refused there. Only an owner session sets it,
on the machine's page in Settings → Machines; it is deliberately absent from
the SDK and CLI, and machine credentials cannot change it. Read it with
`bb machine list --json`.

**Machine server access.** `machineServerUrl` (Settings → Machines → Server URL
reachable by machines; HTTP or HTTPS without embedded credentials) falls back
to `BB_EXTERNAL_URL` when unset. Machines and apps reach the server over every
set-up access provider ("route"), in order: `serverAccessOrder` lists ids to
put first (with the `serverRoutes` experiment, others follow by kind: local
network, private overlay such as the Tailscale plugin's Serve address, relay
such as bb connect, custom; otherwise by install order with Manual last;
providers of one kind follow the earliest-installed plugin). Plugin routes are
set up and turned off in their plugin's settings. `localNetworkEnabled`
(default `false`) adds `local-network`, which makes bb also listen on this
computer's private LAN addresses without a restart (only with the
`serverRoutes` experiment, which also controls whether routes are advertised);
`tailscale` uses the Tailscale plugin's Serve address; `direct` (Manual) uses
your own URL. Manage them in Settings → Machines → How devices reach this
server or with `bb server access list|add|remove|order`; `add direct <url>`
sets the URL.

**Daemon updates.** Machines install the host package from the owning server
(falling back to npm only when the server has no package route) under the
machine's bb data directory, so enrollment needs no `sudo`. Installed services
run with `--auto-update`: daemons follow newer server protocols, never
downgrade, and retry failures with backoff from 5 seconds to 5 minutes. Remove
the flag from the launchd plist or systemd user unit and reload the service to
opt out.

### Machine installer

`BB_DATA_DIR` on the installer selects the machine's state directory instead of
`~/.bb-machines/<server-host>`. Enrollment refuses the default `~/.bb` unless its
`host-id` already names this machine.

On Linux the installer installs a persistent systemd user service, retrying with
the runtime path from `loginctl` when the user bus is unavailable and failing
before enrollment if it still cannot reach it. In containers and on machines
without systemd as init it runs a detached daemon instead. Set
`BB_INSTALL_SKIP_SERVICE=1` on the installer command only when running without a
service is intentional; nothing then restarts the daemon after a reboot.

The installer writes these `config.json` fields; they are managed by bb, not
user knobs. Do not copy, edit, or commit them, and re-add the machine instead of
changing them:

- `serverUrl`: the server this machine belongs to.
- `serverHeaders`: private request headers from the access provider, passed to
  the daemon and its bundled `bb` CLI through `BB_SERVER_HEADERS` (a JSON
  string map) for enrollment, HTTP, WebSocket, and proxy requests.
- `machineCredential` and `connectMachineId`: the legacy bb connect form;
  `machineCredential` is sent as the `x-bb-connect-machine` header.

These secret fields are omitted from `bb-app config list`.

The Settings → Machines installer assigns each standalone daemon a stable local
API port, persisted in the machine data directory; its command accepts
`--host-daemon-port <port>` when an explicit port is needed.

### Machine environment

Settings → Environment variables (scope All projects or one project) and
Project settings → Advanced settings edit encrypted environment variables for
machines. Global values sync into every host daemon, including the primary
host. Project values follow the project across machines and worktrees and are
passed only to operations core runs for that project: agent turns, source
clones, setup/teardown hooks, and new terminals. Plugin host calls receive
global values only.

Precedence: built-in credentials, then global variables, then project
variables; agent-provider contributions win over all of them. An empty string
is an explicit override; deleting a project override restores the inherited
value. Existing terminals keep their launch environment, and agent turns pick
up changes on their next turn.

Values are encrypted with the key in `<dataDir>/machine-environment-key`; back
it up with the database. Names and notes are public metadata, and settings
APIs never return values. CLI: `bb machine env list|set|unset [--project <id>]`
(set reads the value from stdin); SDK: `sdk.system.machineEnvironment` and the
matching `sdk.projects` methods. See `bb guide machines`.

**GitHub credential forwarding.** `machineGitCredentialsEnabled` (default
`true`; the automatic GH_TOKEN switch in Settings → Environment variables)
forwards the server's `gh` login to non-primary hosts as `GH_TOKEN`, a Git
credential helper and SSH URL rewrites for github.com, and author/committer
identity, without installing helper files or global Git config. The primary
host keeps its local Git authentication; a server without a local host daemon
has no primary host, so every machine receives the token. An explicit global or
project `GH_TOKEN` overrides the built-in token. Changes apply to new turns,
setup commands, and terminals.

## Sidebar preferences

Core sidebar, Info panel and plugin choice preferences live in a server-side keyed registry shared by every
window, device, and the CLI. Each key has a typed schema, a default, and a
revision; a write that names a stale revision gets `409
ui_preference_conflict`. Read and write them with `bb settings ui
list|get|set|reset` or `sdk.system.uiPreferences` (see
`bb guide customization`).

| Key                                   | Value                                                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sidebar.threadListProvider`          | Plugin key or `__automatic__` (default): the first installed thread list plugin other than the bundled `thread-list/thread-list`, else the bundled one                                                        |
| `sidebar.navigationProvider`          | Plugin key or `__automatic__` (default): the first navigation from a plugin other than the bundled Navigation plugin, else its `navigation/rail`                                                              |
| `composer.provider`                   | Plugin key or `__automatic__` (default): the composer that draws the input box                                                                                                                                |
| `diff.provider`                       | Plugin key, `__builtin__` (bb's diff), or `__automatic__` (default)                                                                                                                                           |
| `sourceCode.provider`                 | Plugin key, `__builtin__` (bb's source viewer), or `__automatic__` (default)                                                                                                                                  |
| `terminal.provider`                   | Plugin key or `__automatic__` (default): the plugin that draws terminals                                                                                                                                      |
| `threadHeader.titleProvider`          | Plugin key, `__builtin__` (bb's thread title), or `__automatic__` (default)                                                                                                                                   |
| `threadRail.outlineProvider`          | Plugin key, `__builtin__` (bb's thread outline), or `__automatic__` (default)                                                                                                                                 |
| `fileOpener.byExtension`              | JSON map of extension to plugin key or `__builtin__` (bb's preview), such as `{"md":"simple-notes/docs"}`; a missing extension is Automatic                                                                   |
| `fileOpener.byFilename`               | JSON map of lowercase file name or `*` pattern to plugin key or `__builtin__`, such as `{".env.*":"monaco-editor/monaco"}`; claimed names route before extensions, and a missing name is Automatic            |
| `codeFence.byLanguage`                | JSON map of code fence language to plugin key or `__builtin__` (bb's code block); a missing language is Automatic                                                                                             |
| `messageDirective.byName`             | JSON map of directive name to plugin key or `__builtin__` (show as text); a name several plugins claim shows a plugin picker in the message until it is listed                                                |
| `pluginPart.byName`                   | JSON map of a replaceable part of a plugin, `<pluginId>:<slot>`, to plugin key or `__builtin__` (the owner's own part); a missing part is Automatic                                                           |
| `sidebar.pluginPanelOrder`            | Navigation destination order                                                                                                                                                                                  |
| `sidebar.visiblePluginPanels`         | Navigation destinations shown, or `null` for every destination                                                                                                                                                |
| `sidebar.footerOrder`                 | Footer action order                                                                                                                                                                                           |
| `sidebar.hiddenFooterItems`           | Footer actions moved into More                                                                                                                                                                                |
| `sidebar.updates.providerCli`         | `true` (default) counts provider CLI updates in the sidebar update button; `false` leaves them out of its count, card, and the card's update button (Settings → Updates and `bb updates` still list them)     |
| `sidebar.updates.skipped`             | Updates hidden by Skip on the sidebar update card; the button stays hidden until an update outside this list arrives, and `[]` (default) shows it again (Settings → Updates and `bb updates` still list them) |
| `threadContextCard.pinned`            | `true` (default) keeps a thread pane's thread context card open beside the transcript when the pane is wide enough; `false` opens it only from the header                                                     |
| `threadContextCard.collapsedSections` | Folded thread context card sections (`<pluginId>/<sectionId>`, or `bb--core/<sectionId>` for bb's own); sections start open and the list is shared by every thread                                            |
| `infoPanel.collapsedSections`         | Collapsed thread Info panel sections as `<pluginId>/<sectionId>`, such as `bb--core/forks` or `bb--git/commits`; legacy bare ids still resolve                                                                |

A legacy `__builtin__` thread list or terminal selection resolves to the bundled
plugin.

The provider keys above pick which plugin draws a surface only one plugin can
draw, with one rule for every slot and every map key, bb's bundled plugins
included. A plugin key (`<pluginId>/<registrationId>`) wins while its plugin is
installed and enabled; otherwise the pick behaves as `__automatic__` until the
plugin returns. Automatic picks the first plugin you installed (by plugin id),
then bb's own (bundled or from bb's official marketplace), then bb's built-in view. A message directive claimed by
several plugins has no automatic winner. Each device remembers its last value
of these keys so the first paint already uses your pick, and picks this device
made before they were synced (diff and source renderers, file openers) move to
the server once, if the server is still at the default. Change them in
Settings → Appearance (Markdown for code blocks and directives), Settings
→ Files → File openers, or with `bb settings ui set`,
for example `bb settings ui set messageDirective.byName '{"task":"tasks/task"}'`.
Footer IDs are `builtin:settings` (top list layout only), `builtin:mobile`,
`builtin:report-bug`, and
`plugin:<encoded pluginId>/<encoded registrationId>`; unknown and
disabled-plugin IDs are retained, and new actions default to visible. The
footer can also be edited from its More menu or Settings → Appearance → Sidebar
footer.

The bundled Navigation plugin draws the navigation. Its default layout,
`navigation/rail`, is a vertical rail on the left edge of the sidebar that holds Home (the last thread),
the visible destinations (Plugins, Skills, plugin panels), More (hidden
destinations and Customize navigation), and Settings at the bottom. New thread sits
in the sidebar header and cannot be hidden from the rail. The list beside the rail swaps
between the thread list, Plugins, Skills, and Settings; collapsing the sidebar
leaves only the rail. On narrow windows and phones the rail sits inside the
drawer. In the macOS desktop app, wide windows add a title bar with the window
controls, Back and Forward, and the sidebar toggle.

With `sidebar.navigationProvider` set to `navigation/top-list` (Settings →
Appearance → Navigation), there is no rail. The visible destinations, New
thread among them, and More (hidden destinations and Customize navigation) are
labeled rows above the thread list, with plugin panel badges at the end of
their row. New thread can be reordered and hidden like any other row.
Settings is a footer action, and the Settings, Plugins, and Skills lists start
with a Back to app row. Collapsing hides the whole sidebar, and the macOS
desktop app keeps the window controls over the sidebar instead of a separate
title bar. A navigation plugin gets the rail or list layout its registration
declares, and a list navigation can bring its own controls beside the sidebar
toggle; legacy `__builtin__` and `navigation/navigation` read as
`__automatic__`. Disabling the Navigation plugin with no other navigation
plugin installed leaves the list layout with no destinations; Settings stays
in the footer.

The layout keys `sidebar.organizationMode`, `sidebar.threadGrouping.environment`,
`sidebar.chronologicalSort`, `sidebar.sortDirection`, the three section-order
keys, and `sidebar.hiddenGroups` are legacy: the
bundled Thread list plugin copies non-default values once and then keeps its
own preferences ([Thread list plugin](#thread-list-plugin)).

Sidebar width and open state stay in each browser tab or desktop window; a new
window starts from the most recent choice in that browser. The command
palette's Active/Archived filter is browser-local and has no CLI/SDK setting.

## Notifications, row metadata, and idle updates

The push-notifications plugin removes a
thread's notifications once the thread is read on any client (opened, marked
read, or sent a message). Registered phones and tablets get a silent push
(`{"kind":"dismiss","threadId":…}`; `_contentAvailable` on iOS, data-only on
Android) that the mobile app's background task uses to remove that thread's
delivered notifications, and open web and desktop clients close the system
notification they are showing for it. Phones need a mobile app version with
the background task; an older Android app in the foreground would list the
silent push as a blank notification.

bb skips the push-notifications plugin's web and desktop system notification
for a thread that is open in a visible, focused bb window or browser tab of the
same origin. Each such window holds a shared Web Lock for its thread, so the
window that claims a notification also sees threads focused in other windows.
Other threads, notifications without a thread, and mobile push are unaffected.

Thread row metadata adds Metadata to the built-in
thread list's Organize → Rows menu. With it checked (`showRowMetadata`), plugins draw details such as
GitHub PR Status's pull request number on a line under each thread title.

Updating when idle lets bb update itself once no
thread is running instead of interrupting them. Settings → Updates gains an
"Restart and update bb automatically" switch ("Restart and update the server
automatically" when the desktop app talks to a separate server), saved as the `autoAppUpdate` app
setting and off until you turn it on; `bb updates app auto on|off` does the
same. While it is on, bb checks for an update right away, 30 seconds after the
server starts, and every hour (a `git fetch` of origin/main in source
mode, the npm registry, or the desktop updater) and installs what it finds
once no thread is running; turning it off stops the checks and drops a
waiting update. The Server row then reads "Updates when all threads are
idle", with Update now (which still asks before interrupting) and Skip this
version in its menu. Skip this version (or `bb updates app cancel`) skips that
version (stored as the `skippedAppUpdate` app setting) until a newer one
appears, and the automatic check also skips a version whose last update
attempt failed; Update still installs a skipped version.
`bb updates app apply --when-idle` waits for threads once, without the
switch, so an agent can update bb from its own thread. bb starts a waiting
update after running threads stay at zero for five seconds and waits again if
a thread starts before it restarts. From the moment bb decides to restart
into an update (Update, Update now, a waiting update, or
`bb updates app apply`) until it
stops, new sends, including Send now and retries, wait in the thread's queue
as "Sending after bb restarts to update" (`app-update` in `bb thread queue`)
instead of starting turns the restart would cut. bb sends them when it starts
again, after any resume `resumeThreadsAfterRestart` queues, in order; if the
update is deferred, cancelled, or fails, it sends them at once. See `bb guide machines`.

## Daemon session resume

A machine's daemon session outlives a dropped WebSocket. When the socket closes
for any reason other than the daemon shutting down, the server keeps the
session active for 30 seconds (`reconnectGraceMs` in session open): terminals,
pending host requests, Connect sharing and the host's connected status stay as
they are, and messages for the daemon queue up. A daemon that reconnects in
time resumes the same session with `/internal/ws?sessionId=…&resumeFrom=<n>`,
and each side re-sends only the messages the other has not acknowledged. Past
30 seconds the session ends as `expired` and the daemon opens a new one.

## Thread context card

A running thread's details sit in the thread context card at the upper-right
of its pane: bb's parent thread and child threads, the Git plugin's changes,
which open the Diff tab, and GitHub PR Status's pull request. The context row
above the composer drops those segments and keeps other plugins' segments; the
project, environment, and branch stay below the composer, side chats keep
their context row, and a new thread's composer is unchanged.
A header button opens the card or pins it: a pinned card sits beside the
transcript in a wide pane and moves the transcript aside in a medium one,
and a narrow pane or window keeps the context row above the composer and
opens the card over the transcript. The pin applies to every thread. A
pinned card keeps its place from the first frame, so the transcript never
moves when rows load. If no row has anything to show after a second, the
card fades in saying "Nothing to show yet". Before the saved pin arrives, the card lays out from the
pin this device last saw, or pinned if it has seen none. Phones keep the
context row above the composer and show no card. Plugins register thread context with
`app.slots.experimental_threadContextItem` and bb places it in the context row,
the card, or both.

## CPU priority, plugin styles, and database checkpoints

bb keeps itself responsive when agents saturate the CPU. The host daemon
starts provider processes and environment setup and teardown scripts at nice
10 (below-normal on Windows), inherited by the builds and tests they run;
terminals keep normal priority. On macOS the launcher also starts the server
and daemon with application scheduling (`taskpolicy -a`).

The app requests each plugin's stylesheet with
`css-scope=plugin-attribute-v1`. bb then keys the plugin's utilities on an
attribute named after the plugin, `data-bb-plugin-scope-<id>`, so style
updates inside other plugins' UI, such as the sidebar and composer, skip that
plugin's rules. The app adds the attribute to every element labeled
`data-bb-plugin`, including ones a plugin creates itself.

SQLite WAL checkpoints for `bb.db` and plugin `data.db` files run off the
server's main thread. A background worker thread opens its own connection to
each database. Every 100 ms it asks that connection for the WAL's size with
`wal_checkpoint(NOOP)`, which copies nothing, and runs
`wal_checkpoint(PASSIVE)` once the WAL holds 1,000 frames the database file
lacks, the same point SQLite's default autocheckpoint would; it checkpoints
right away again while the WAL holds 4,096 frames or more and is still
growing. Small commits therefore cost no fsync until 1,000 frames accumulate.
The server's own connections set
`wal_autocheckpoint=0`, so a commit no longer copies the WAL into the
database file and fsyncs it. If sustained writes grow the WAL past 16,384
frames across two worker passes, the server checkpoints the small remaining
tail itself between tasks and logs "Sustained writes outpaced the WAL
checkpoint worker". The hourly incremental vacuum waits for a worker pass
around each chunk instead of checkpointing inline. If the worker exits or
cannot open a database, those connections go back to checkpointing on
commit and bb logs a warning; a worker that had started restarts after
10 seconds.

## Experiments

Experimental surfaces are changed in Settings → Experiments or with
`bb settings experiment <key> <true|false>`. All experiments start off.
bb stores only the experiments you set; the others follow the shipped default.

The `earlyAdopter` general setting (the Become an early adopter banner on
Settings → Experiments, `bb settings general earlyAdopter on`) switches the
shipped default to the early adopter default: experiments marked Early adopter
(currently `compactExpiredCache`, `pluginUpdates`, `serverRoutes`,
`inlineVisEmbedAssets`, `replyToThreads`, `bbHarness`, `bots`, `dots`, `grokBot`,
`sidebarPagination`, and `storedTimeline`) turn on, and the rest stay off.
An experiment you set yourself keeps your value either way.
`/system/config` and `sdk.system.config()` return the resolved values in
`experiments`.

- `compactExpiredCache` (on for early adopters) reports `compactionOfferAt` on a thread's context
  usage (timeline `contextWindowUsage` and `bb thread context`) once the
  provider has reported a prompt-cache lifetime, the provider supports manual
  compaction, and the context holds at least 100k tokens. After that time the
  composer shows a Compact chip beside the context meter; while it is on, the
  next send passes `compactFirst` so the server runs `/compact` and queues the
  message behind it. Clicking the chip keeps the full history for that one
  send.
- `serverMove` enables Move server here in Settings → Machines,
  `bb server move`, `bb server export`, and old server copy deletion; while off
  those routes return 403 `server_move_experiment_disabled` (status and cancel
  stay available). See `bb guide machines`.
- `performanceDiagnostics` turns on server performance diagnostics: slow
  database, API, and event-loop logging, slow SQLite query plan warnings,
  periodic performance samples, and continuous V8 CPU profiles written every
  30 seconds to
  `<dataDir>/logs/performance/`. Profiles are kept for 12 hours with a 1 GB
  total cap (oldest first), and a profile over 12 MiB is discarded. It needs
  startup permission from `BB_PERF_DIAGNOSTICS=1` or the launcher flag
  `--perf-diagnostics` (`pnpm start`, `pnpm start:worktree`, `bb-app`), which
  requires a restart; without it the toggle is hidden and cannot start
  collection. The experiment itself applies live; turning it off restores
  normal logging and flushes the in-flight profile, keeping saved files.
- `pluginUpdates` (on for early adopters) adds a Plugins section to
  Settings → Updates: one row per tracking plugin with an update (installed →
  candidate version and an Update button), Update all for compatible updates,
  and candidates blocked by `engines.bb` or `engines.bbPluginSdk` with the
  reason. Opening the page re-checks tracking sources, and the sidebar updates
  badge counts plugin updates. While it is off, the six-hourly background check,
  `bb plugin outdated`, `bb plugin update`, and Settings → Installed plugins
  work as before.
- `serverRoutes` (on for early adopters) advertises every available server
  access route (see [Multi-machine](#multi-machine)) to machines in daemon
  session open and to apps in `/system/config` `routes`, and makes the
  `local-network` route available to add. A machine dials the highest route in
  its order that answers and stays on it until the connection drops. While it is off, the server advertises
  `routes: []`, `local-network` is unavailable, and machines use only the URL
  they were installed with. It applies when each machine next opens a session
  or receives `server-routes.replace`.
- `inlineVisEmbedAssets` (on for early adopters) makes the inline-vis plugin
  embed the relative images, media, scripts, stylesheets and stylesheet
  references of an HTML file it shows as `data:` URLs, up to 16 MiB per page,
  in the message and in its expanded sidebar page. The page's sandboxed frame
  never sends the bb connect session cookie, so without embedding those files
  fail to load remotely. While it is off, they load from the file routes as
  before.
- `replyToThreads` (on for early adopters) shows the Bulk reply plugin's
  Reply to N threads in the sidebar selection menu. It opens one composer
  whose message is sent to every selected thread as a follow-up, queued
  behind a running turn or steered in as `steerActiveThreadOnEnter` decides,
  with bb's model picker when the threads share a provider. It gates only the menu entry; the plugin's
  `bb bulk-reply send` command works either way.
- `storedTimeline` (on for early adopters) keeps each thread's timeline rows in
  the server's database, and in memory until nobody has read the thread for ten
  minutes, instead of rebuilding them from the thread's events. The rows are a
  copy that can be made again: when the setting that shaped them, the thread's
  history or bb's own row format changes, bb makes them again from the events.
  Each time a thread settles, bb compares the kept rows of its latest page with
  rebuilt ones; if they differ it logs `A kept thread timeline is wrong` with
  the thread and the field, and rebuilds that thread's timeline as before until
  the next restart. While it is off, timelines are rebuilt as before and kept
  rows are removed in the background.
- `sharing` lets the owner invite other people to this bb with a link and choose
  what each of them can see and do (Viewer, Editor or Admin on a thread, a project
  or the whole bb). It needs Require sign-in, which can't be turned off while other
  people use the bb. While the experiment is off, only the owner can use the bb: other
  people's requests answer 401 `sharing_off`, and their roles are kept. See
  `bb guide people`.
- `bbHarness` (on for early adopters) turns on the bb harness plugin: an
  agent that runs inside the bb server and reaches machines only through its
  tools, so a thread needs no project, environment or machine. While it is
  off, the plugin registers nothing: no `bb-harness` provider in the model
  picker, no sign-in, no AI service, and its harness file is not opened. A
  change takes effect at once, with no restart: bb reloads the plugin, which
  stops a bb harness turn that is running. With it off, an existing bb harness
  thread can be read but not continued until it is turned on again.
- `dots` (on for early adopters) lets the owner link ChatGPT Dots in
  Settings → Plugins → Dots. Turning it off stops synchronization and keeps
  stored threads.
- `grokBot` (on for early adopters) lets the owner link Grok Bot conversations
  in Settings → Plugins → Grok Bot. Turning it off stops synchronization and
  keeps stored threads.
- `bots` (on for early adopters) adds Bot to the model picker. Share a
  Bot like any other thread. It requires `bbHarness`. Turning either experiment off stops
  new check-ins and leaves existing Bot threads readable. Profiles and schedules
  are kept; overdue checks can run when both experiments are on again.

## Thread Timeline Window

`BB_FF_TIMELINE_WINDOW_EVENT_BUDGET` (default 1500) guides how many
conversation groups a timeline page selects and caps the content leaves it
returns. It is a server-start operator setting, not a hard limit on query
bytes, events, or CPU: one large turn can need substantially more work. Pages
target 4 MiB of rendered rows.

When you open a thread whose turn finished while you were away, the NEW
divider sits above the turn's answer: its final assistant message, or the
error that ended it. The turn's tool calls and in-between notes stay above the
divider. A message that started a new turn keeps the divider above it, a turn
that is still running or has no answer puts it above the first row after your
read point, and the divider never lands on your own message.

Timeline builds slower than 150 ms log `Thread timeline build blocked the event
loop` with main-thread CPU time and context-switch counts, and event-loop
stalls over 500 ms log `Event loop stalled`, both at `info`.

## Plugins

Plugins are on by default. Builtin plugins ship with bb; the official plugins
(GitHub, Docs, Memory, Tasks) ship bundled in the app, install from that copy
without network access, and update with bb releases. See `bb guide plugins` for
installing, sources, updates, and marketplaces, and the `bb-plugin-authoring`
skill for manifests and `engines` ranges. Plugins are full-trust code running
inside the bb server process.

Plugin state lives under the data dir:

```
<dataDir>/plugins/<id>/data.db     Per-plugin SQLite database (when it uses
                                   incremental auto-vacuum, bb returns its
                                   free pages to disk hourly)
<dataDir>/plugins/snapshots/<id>/  Rollback copy of a plugin's state taken
                                   before an update; deleted once the update
                                   settles, or at the next restart after a
                                   rollback
<dataDir>/plugins/<id>/secrets/    Secret settings and the plugin HTTP token
<dataDir>/plugins/<id>/logs/       bb.log output and the plugin's failures
                                   (plugin.log, JSONL, rotated at 5MB; read
                                   with `bb plugin logs <id>`)
<dataDir>/plugins/git/, npm/       Managed installs for git:/npm: sources
<dataDir>/marketplaces/staging/    Throwaway checkouts for git: marketplace
                                   refreshes
<dataDir>/skills-generated/        Server-generated skills (the
                                   plugin-commands skill)
```

Marketplace catalogs live in the bb database. The reserved `bb-community`
marketplace comes from `BB_MARKETPLACE_URL`. A `git:` marketplace reads
`marketplace.json` from the repository root, or from the directory saved with
`bb marketplace add --subdirectory <relative-path>`. The server checks installed
plugins for updates every 6 hours but never applies them.

Plugin settings are changed on the plugin's page under Settings → Installed
plugins, with `bb plugin config <id> set <key> <value>`, or with SDK
`plugins.updateSettings({ pluginId, values })`. Running plugins receive changes
live.

### Multi-plugin repositories

An optional `.bb/plugins.json` collection manifest at a repository root
indexes several plugins, each a directory with its own `package.json` and `bb`
manifest:

```json
{
  "$schema": "https://getbb.app/schemas/plugins.schema.json",
  "schemaVersion": 1,
  "name": "acme-plugins",
  "plugins": [
    { "name": "notes", "source": "./plugins/notes" },
    { "name": "status", "source": "./plugins/status" }
  ]
}
```

The file is strict: `schemaVersion` must be `1`, names match
`^[a-z0-9][a-z0-9-]*$`, unknown fields and duplicate names are rejected, and
each `source` is a repository-relative directory starting with `./` (absolute
paths, `..`, empty segments, and the repository root are refused). An invalid
file is rejected whole. It is an index only and never overrides a plugin's
identity, branding, entry points, or engine ranges. Select an entry with
`bb plugin install … --plugin <name>`.

### BB guide

BB guide is installed and enabled by default. Its boolean settings, all
default `true`, are `introduction` (the BB introduction), `skills` (all four
bundled skills), and `bbCli`, `pluginAuthoring`, `skillCreator`, and
`submitPlugin` (individual skills; `submitPlugin` controls `publish-a-plugin`
and keeps its old key). They apply the next time agent
configuration is assembled. Disabling the plugin removes its introduction and
skills.

### Claude Code provider

| Setting                      | Default | Effect                                                                                                                                                                                                                                                                |
| ---------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subagentsDisabled`          | `false` | Removes native Agent, Task, and ListAgents tools from the model context. Changes restart Claude before the next turn, preserving the conversation.                                                                                                                    |
| `disable1MContext`           | `false` | Sets `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` (`0` when off).                                                                                                                                                                                                               |
| `chromeEnabled`              | `false` | Starts Claude Code with `--chrome` for Claude in Chrome tools, which bb otherwise leaves off even when the interactive `claude` CLI enables them; the host needs the extension and a claude.ai login (API-key sessions stay off).                                     |
| `artifactsEnabled`           | `false` | Sets `CLAUDE_CODE_ARTIFACT=1` so Claude Code loads its Artifact tools (read, publish, and edit claude.ai artifacts), which it withholds from SDK sessions by default; when off, bb leaves any inherited value alone. Claude may publish private pages without asking. |
| `sandboxEnabled`             | `true`  | Runs Bash in Claude Code's sandbox in Accept Edits and Approve for me modes; `false` uses Claude Code's own approvals and sandbox settings.                                                                                                                           |
| `fullAccessApprovalsEnabled` | `false` | Shows Claude Code's own prompts in Full Access (`permissions.ask` rules, PreToolUse hooks that answer `ask`, and built-in safety checks); `false` approves every request. Applies from the next turn without a restart.                                               |
| `commandDescriptionsEnabled` | `false` | Titles Bash command rows with Claude's short description of the command instead of the command itself; approval prompts and the expanded row still show the command. Takes effect from each thread's next message; existing rows keep their titles.                   |

Set them with `bb plugin config provider-claude-code set <key> <value>`. Unless
noted, a change restarts the thread's Claude process before its next turn,
keeping the conversation. Memory, native subagents, and the Workflow tool are toggled on
the plugin's page in Settings → Plugins → Claude Code provider (see `bb guide providers`).

Two host-daemon environment variables reach the Claude Code bridge:
`BB_CLAUDE_CODE_EXECUTABLE` picks the `claude` binary, and
`CLAUDE_CODE_OAUTH_TOKEN` authenticates a machine with no interactive login,
such as a CI runner (mint it with `claude setup-token`). See the
`claude-code-provider` skill.

### Account Pooler [Experimental]

The builtin Account Pooler plugin pools Claude and Codex accounts behind the bb
server. It is disabled on fresh installations (`bb plugin enable
account-pool`), except that a nested server with `BB_ACCOUNT_POOL_PARENT_URL`
enables it. Account tokens and per-machine hub tokens are 0600 files under
`<dataDir>/plugins/account-pool/files/accounts/`. A pool from an earlier bb
keeps them in `secrets/accounts/`; the plugin moves them on its next load.

| Setting                    | Default                                 | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `switchThreshold`          | `0.98`                                  | Shared or model-family quota fraction from which other accounts are preferred; the account still serves matching traffic until upstream refuses it                                                                                                                                                                                                                                                                                                                                                                                 |
| `accountSelection`         | `stay`                                  | `stay` keeps the current account until it passes the threshold or fails, then advances in priority order; `first` always picks the first eligible account in priority order; `spread` picks the eligible account with the fewest recent conversations, then the most weekly quota left for the time until its reset; `expiring-first` picks the eligible account whose longest limit window resets soonest. Except with `stay`, an account that just failed with HTTP 408, 5xx, 529 or a connection error goes last for one minute |
| `anthropicUpstreamBaseUrl` | `https://api.anthropic.com`             | Upstream for Claude traffic; only for tests and QA with a fake upstream                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `codexUpstreamBaseUrl`     | `https://chatgpt.com/backend-api/codex` | Upstream for Codex traffic; only for tests and QA with a fake upstream                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Inspect and change them with `bb pool config` and
`bb pool config set <key> <value>`. Values stored through `bb.settings` by
older builds are not migrated. Provider routing is persisted per provider and
defaults on; `bb pool routing <claude|codex> --off` stops it. See the
`account-pool` skill for accounts, ordering, and routing.

### Concurrency limit

The builtin Concurrency limit plugin caps running threads. The overall limit is
unlimited by default; each host defaults to Auto (one thread per available
processor), a blank host field restores Auto, and `0` pauses new work for that
scope. Configure it on its autosaving plugin page or with
`bb concurrency-limit status|global|host`; see the `concurrency-limit` skill.

### Worktree warm pools

The builtin Worktree plugin can keep warm worktrees for a project so new
worktree threads on the default base skip `git worktree add` and the setup
script. It is off for every project; set a project's size from 0 to 4 on the
plugin's settings page or with `bb worktree pool set <project-id> <size>`, and
list them with `bb worktree pool status`. A machine can keep its own count with
`--host <host-id>`, or follow the project's again with the size `project`. See
[Warm worktrees](worktrees.md#warm-worktrees) and the `worktree` skill.

### GitHub Star

The builtin GitHub Star plugin (`bb--github-star`) asks once for a star on
GitHub after more than five prompts, when the window has been idle for 30
seconds. The server records that it asked, so no other window or device asks
again. Disable the plugin to never be asked.

### Server switcher

The builtin Server switcher plugin (`bb--server-switcher`) is off by default.
Enable it in Settings › Plugins or with `bb plugin enable bb--server-switcher`
to add a **Servers** item to the sidebar footer in bb Desktop and the mobile
app. It lists the servers the app keeps, with a check on the current one;
choosing another moves the window to it. **Add server…** opens bb Desktop's Add Server dialog or the
mobile app's Settings › Servers › Add, and **Sign in to bb Connect…** appears
whenever bb Desktop's Server menu offers the same sign-in. A web browser keeps
no server list, so the item is absent there. Hide it from the footer like any
other item, or disable the plugin again to remove it.

### Keep Awake

The builtin Keep Awake plugin prevents idle system sleep on selected macOS and
Windows hosts while bb runs; on macOS it runs
`/usr/bin/caffeinate -i -w <worker-pid>`. Closing the lid or choosing Sleep
still sleeps the machine. Its settings are an enable switch and an
all-or-selected host list, set on its autosaving plugin page or with
`bb keep-awake status|enable|disable` and `bb keep-awake hosts all|<host-id>...`
(each accepts `--json`).

### Push notifications

The builtin Push notifications plugin's `mobileEnabled`, `webEnabled`, and
`desktopEnabled` booleans default to `true`. `expoPushUrl` (default
`https://exp.host/--/api/v2/push/send`) is the relay URL, read on every send;
delivery receipts are read from `getReceipts` next to it, 15 to 20 minutes after
a send and also after a server restart, and devices they report as unregistered
are removed.
`defaultLevel` (default `all`) and `childLevel` (default `input-only`) set
top-level and child thread levels. `activeDeviceFirst` (default `false`) sends
thread notifications first to the kind of device (phone, browser, or desktop
app) used in the last two minutes, and to the others 90 seconds later only if
the thread is still unread. Set them with
`bb plugin config push-notifications set <key> <value>`. Web and desktop
notifications need an open bb tab or window, HTTPS or localhost, and
per-device permission; the plugin's settings page offers permission and test
controls. See the `push-notifications` skill for levels, devices, and
`bb push-notifications test|thread`.

### Storage & retention

The bundled Storage & retention plugin is disabled by default
(`bb plugin enable bb--storage-retention`). Configure it in its sidebar panel,
where every setting saves immediately, or with `bb storage retention`, which
previews until `--save --yes`. It keeps its policy and latest run in its own
storage; there are no general app settings for retention.

| Setting                                              | Default | Flag                                                                          |
| ---------------------------------------------------- | ------- | ----------------------------------------------------------------------------- |
| Archive after / delete after                         | Never   | `--archive-after <days\|never>`, `--delete-after <days\|never>` (1–3650 days) |
| Delete thread storage on archive                     | Off     | `--delete-storage-on-archive <true\|false>`                                   |
| Delete development data when its checkout is removed | Off     | `--delete-dev-data-on-checkout-removal <true\|false>`                         |

Archive eligibility uses each affected member's `updatedAt`; deletion requires
every lifecycle member to have been archived past the cutoff. The plugin uses
the SDK thread listing and archive/delete APIs, accepting changes between
inspection and mutation, and disabling it stops retention without losing the
saved policy. Development-data cleanup stores no removal history in the core
database. The plugin owns the disk scanner, cached reports, classification,
and host-worker file operations behind `bb storage usage` and the cleanup
commands; background cleanup started from the page survives navigation and
reconnects. See the
[plugin skill](../plugins/storage-retention/skills/storage-retention/SKILL.md).

### Git and GitHub PR Status plugins

The builtin Git plugin's settings page has two switches:

- `showGitChanges` (default `true`), Show Git changes above the composer.
  `false` hides the untracked, uncommitted, and committed file summary,
  expanded file list, and merge-base picker above every thread composer.
- `showCommitButton` (default `false`), Show Commit button. `true` shows the
  Commit action in the thread header and overflow menu when the folder has
  uncommitted changes.

The builtin GitHub PR Status plugin's `showPullRequest` (default `true`) is
Show pull request above the composer on its plugin page. `false` hides the pull
request status, Mark ready and merge actions above every thread composer; the
Info tab's Pull request row stays. Thread relationships and environment warnings
stay visible either way.

```bash
bb plugin config bb--git set showGitChanges false
bb plugin config bb--git set showCommitButton true
bb plugin config bb--github-pr-status set showPullRequest false
```

Upgrading copies the former Settings → General switch's saved value into
`showGitChanges` and `showPullRequest`. The Commit button starts off for
everyone.

### Ask User Question plugin

The builtin Ask User Question plugin keeps an unanswered question card open for
30 minutes by default. When it expires, the agent receives a timeout result and
the card closes. Choose `1 hour`, `4 hours`, `8 hours`, `24 hours`, `3 days`, or
`7 days` under the plugin settings, or configure it from the CLI:

```bash
bb plugin config ask-user-question set questionTimeout "24 hours"
```

The setting applies to questions asked after it changes. A server restart still
closes every open card.

### Provider retry plugin

The builtin Provider retry plugin is enabled on fresh installations. It queues
a retry after Codex and Claude Code subscription-window limits that report a
reset time, and retries provider overloads with backoff. `maximumWait`
(`6 hours` default, `24 hours`, or `No limit`) skips scheduling resets beyond
that horizon:

```bash
bb plugin config provider-retry set maximumWait "24 hours"
```

Disable it with `bb plugin disable provider-retry`. See the `provider-retry`
skill.

### Workflows plugin

The builtin Workflows plugin is disabled on fresh installations
(`bb plugin enable workflows`). Its settings are bounded integers:

| Key                    |    Default |       Allowed range | Behavior                                               |
| ---------------------- | ---------: | ------------------: | ------------------------------------------------------ |
| `maxActiveRuns`        |        `4` |            `1`–`32` | Concurrent runs across the plugin; changes apply live. |
| `maxConcurrentAgents`  |        `8` |            `1`–`64` | Concurrent agent calls within one run.                 |
| `maxAgentCalls`        |      `100` |          `1`–`1000` | Total agent calls within one run.                      |
| `totalRunTimeoutMs`    | `86400000` | `60000`–`604800000` | Maximum total run duration in milliseconds.            |
| `retentionDays`        |        `7` |          `1`–`3650` | Days to retain completed workflow data.                |
| `maxNotificationBytes` |    `16384` |     `1024`–`262144` | Maximum UTF-8 size of a completion notification.       |

The settings other than `maxActiveRuns` are snapshotted into each new run. See
the `workflows` skill.

### Thread list plugin

The bundled Thread list plugin owns the sidebar thread list layout, synced to
every window. Change it from the list header's Organize and Filter menus, a
row's Customize actions, or `bb thread-list prefs get|set|reset <key>`
(`set` takes JSON; a bare word is a string). See the `thread-list` skill.

| Key                   | Default                           | Values                                                                                                                                                 |
| --------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `organizationMode`    | `chronological`                   | `project`, `chronological` (Custom), or `machine`                                                                                                      |
| `environmentGrouping` | `auto`                            | `true` collapses sibling threads sharing a worktree into one row, `false` never does, `auto` groups except in `chronological`                          |
| `groupByReadStatus`   | `false`                           | Lists unread threads above the rest; exclusive with environment grouping                                                                               |
| `chronologicalSort`   | `updated`                         | Sort field for `chronological`                                                                                                                         |
| `sortDirection`       | `default`                         | `default`, `ascending`, or `descending`                                                                                                                |
| `sectionOrder`        | `["pinned","projects","threads"]` | Top-level order by project; `manualSectionOrder` and `machineSectionOrder` cover the other modes                                                       |
| `hiddenGroups`        | `[]`                              | Items moved into More: `threads`, `archived`, `project:<id>`, `section:<id>`, `machine:<hostId>` (`machine:no-machine`); `set` replaces the whole list |
| `threadLifecycles`    | `["active"]`                      | Main list filter: choose `["active"]`, `["archived"]` or `["active","archived"]`                                                                       |
| `showArchived`        | `false`                           | `true` opens the separate archive by date without changing the main list filter                                                                        |
| `rowActions`          | `["bb--core/archive"]`            | Up to three thread action keys in display order; see below                                                                                             |
| `showProviderIcons`   | `false`                           | Shows the provider icon before each thread title                                                                                                       |
| `showRowMetadata`     | `false`                           | Shows plugins' metadata on a line under each thread title                                                                                              |
| `showEmptyProjects`   | `true`                            | `false` hides project groups with no visible threads when organized by project                                                                         |
| `collapsed*`          | `[]`                              | Collapsed sections, projects, threads, environments, custom sections, and machines                                                                     |

`rowActions` keys are `bb--core/<id>` (`split`, `newThreadInEnvironment`,
`copyLink`, `read`, `pin`, `rename`, `archive`, `delete`), `thread-list/move`,
or a plugin's `<pluginId>/<actionId>`. Bare legacy ids and `core/<id>` keys
migrate to current keys. A key whose action is hidden for a row, or whose
plugin is not installed, is skipped on that row.

Cmd/Ctrl+Shift-click toggles a row in a multi-thread selection (starting from
the open thread), Shift-click selects the visible range from the last clicked
row, and a plain click, Cmd/Ctrl-click, Escape, or a click outside the sidebar
clears the selection. Right-clicking a selected row offers Mark read/unread,
Pin/Unpin, Notifications, Move to section, Archive (Unarchive when every
selected thread is archived), and Delete for the whole selection. Archive and
Delete ask once for the whole selection, counting child threads that are not
selected, and act on the topmost selected threads; Archive skips the question
when the Archive confirmation setting is off. Dragging a selected row moves
every selected thread onto a section, under a thread, or into Pinned, or drops
them onto a composer as one mention per thread. Cmd/Ctrl-click still opens a
thread in a split.

### Connect and bb account

Remote access makes this server reachable at `https://<handle>.getbb.app` once
it is signed in to a getbb.app account. The builtin bb account plugin holds the
server credential in its plugin KV (in `bb.db`); the builtin connect plugin
holds the tunnel while the server runs. See the `bb-account` skill for signing
in and the `share-server-links` skill for `bb connect` and port shares.

| Connect setting          | Default | Effect                                                                                                                 |
| ------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `remoteAccess`           | `true`  | The Remote access switch; `false` closes the tunnel and machine shares without signing out. Also `bb connect off\|on`. |
| `sendRemoteInstructions` | `true`  | "Tell agents about remote access"; `false` suppresses Connect's remote-use agent message without disabling sharing.    |

`bb plugin disable connect` cuts off all remote access. `--server` and
`--base-url` on `bb connect` and `bb account login` accept only
`https://getbb.app` and `https://vibecodethis.site` (plus
`http://bb.localhost:<port>` in a development build).

Settings → Mobile links the iOS TestFlight and Android APK downloads and pairs
the bb mobile app (`bb connect machine-code`, see `bb guide machines`). Mobile
builds, the optional `GOOGLE_SERVICES_JSON` Firebase config, and publishing
are documented in [`apps/mobile/README.md`](../apps/mobile/README.md).

The realtime client WebSocket (`/ws`) negotiates `permessage-deflate`, so
messages of 1 KB or more, such as timeline pushes, are compressed (about 4x for
timeline JSON). It helps clients that reach the server over a network;
the bb connect relay re-frames messages and does not carry it. Terminal
(`/ws/terminals/:id`) and host daemon (`/internal/ws`) WebSockets negotiate the
same compression only when the peer is on another machine: a non-loopback
address, or a request that arrived through a proxy such as Tailscale Serve
(`X-Forwarded-For` or `Forwarded`). From the same machine they stay
uncompressed, since compressing there costs CPU and saves nothing. Daemons
compress what they send at level 1 above 1 KB, as the server does, except
file contents read for a download or preview, which are often already
compressed. Plugin WebSockets are never compressed.

### Modal machines

The Modal sandbox plugin creates machines on Modal. Its settings:
`tokenId` and `tokenSecret` (secret; a Modal API token), `appName` (default
`bb-sandboxes`), and `idleMinutes` (default 15; `0` disables idle suspension,
maximum 1440). Sandboxes run for at most Modal's 24-hour sandbox lifetime.
Without a size preset, a new machine reserves 1 CPU and 2 GiB. The plugin page
also holds named image definitions (the bundled Standard Dockerfile, extra
Dockerfiles, or Modal image IDs) and CPU/memory presets; a saved image applies
to the next new machine. See the `modal-sandboxes` skill.

### Browser Automation

The Browser Automation plugin installs its pinned `dev-browser` release on
first use on each browser host, under the plugin's host storage directory; it
never modifies the user's global npm installation. See the
`browser-automation` skill and `plugins/browser-automation/README.md`. For
isolated development smoke tests only, `DEV_BROWSER_SMOKE_BINARY` and
`DEV_BROWSER_SMOKE_CHROME` select absolute binary and Chrome paths.

### Tailscale

The official Tailscale plugin (`bb plugin install tailscale`, plugin id
`bb--tailscale`) makes this server reachable at
`https://<machine>.<tailnet>.ts.net` through Tailscale Serve. Settings →
Tailscale → **Set up** or `bb tailscale setup` runs
`tailscale serve --bg --yes --https=443 <loopback URL>`, or uses bb's own port
(for example `:38886`) when another service has 443 or already listens on the
tailnet address at that port; a Serve mapping to bb made by hand is adopted
unchanged. bb changes Serve only on setup and on **Remove** (`bb tailscale
teardown`), which removes only the mapping bb created; stopping bb or
disabling the plugin leaves it in place. Once Serve reaches bb, the address is
the `tailscale` machine access provider, and bb accepts it as a request host
without `BB_APP_URL`. See the `tailscale` skill.

| Variable           | Effect                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------- |
| `BB_TAILSCALE_CLI` | Path of the `tailscale` binary to run instead of the platform's standard install path. |

### MCP connections

The bundled MCP connections plugin is off by default; enable it in
Settings → Installed plugins or with `bb plugin enable bb--mcp-gateway`. It connects bb to
MCP servers and gives their tools to agents in every thread. Header values such
as API keys are stored encrypted on the server and are never returned.
Disabling the plugin removes its tools and commands and keeps the stored
connections. See the `mcp-gateway` skill.

### MCP server

The bundled MCP server plugin is disabled by default; enable it with
`bb plugin enable bb--mcp`. It serves a Model Context Protocol endpoint at
`/mcp` on the bb connect address and at `/api/v1/plugins/bb--mcp/http/mcp` on
loopback (`bb mcp status` prints both). Remote apps sign in through the bb
account, and an approved app can run any `bb` command; `bb mcp clients` lists
them and `bb mcp revoke <grant-id>` disconnects one. The loopback address needs
no sign-in and has the same trust as the local `bb` CLI. See the `mcp` skill.

## Desktop browser cookie discovery

The desktop app discovers Chromium and Firefox cookie stores of registered web
browsers with no setting. On Linux, an absolute `XDG_CONFIG_HOME` in the
desktop process environment replaces `~/.config` for discovery (relative values
are ignored), and Flatpak and Snap data directories are also searched. See
`bb guide browser` for the import commands.

## Startup Flags

Use launcher flags for per-run startup details:

```bash
npx bb-app --data-dir ~/.bb-test --server-port 48886 --host-daemon-port 48887
```

The server listens on `127.0.0.1` by default. Set
`--server-bind-host 0.0.0.0` (or `BB_SERVER_BIND_HOST=0.0.0.0`) only when a
trusted network boundary must reach the listener directly: the public API is
unauthenticated and permits command execution and file reads. The only
accepted bind hosts are `127.0.0.1` and `0.0.0.0` (IPv4 only); containers must
also publish the port. With wildcard binding the startup `Server listening`
and `app` lines show `http://0.0.0.0:<port>`.

The data directory holds all bb-managed state: the SQLite database, logs, host
identity, thread storage, custom themes, and plugins. It defaults to `~/.bb/`
for the packaged app. Use `--data-dir` for fully isolated instances.

Other launcher flags: `--no-in-app-updates` ([In-App Updates](#in-app-updates))
and `--perf-diagnostics` ([Experiments](#experiments)).

## Source Development

`pnpm mobile:apk:dev` builds the standalone Android development app, **bb dev**,
with orange icons and package `app.getbb.mobile.dev`. Output is
`apps/mobile/build-output/bb-dev.apk`; append `-- x86_64` for an Intel emulator.
The build command sets `BB_MOBILE_VARIANT=dev` for Expo configuration. Direct
Expo commands accept `BB_MOBILE_VARIANT=production` (the default) or `dev`;
other values fail validation. The dev variant omits production Firebase and
HTTPS app-link registration. See [mobile build instructions](../apps/mobile/README.md#android-local-apk-and-verification).

For source development only, `pnpm dev`, `pnpm start:worktree`,
`pnpm start:worktree-remote`, and `pnpm start` load the repo-root
[dotenv-cli](https://github.com/entropitor/dotenv-cli) cascade. Add a repo-root
`.env` only to override the defaults above.

- `pnpm dev` loads `.env`, `.env.local`, `.env.development`, and
  `.env.development.local`, then overrides `BB_DATA_DIR`, the server URL and
  port, the host-daemon port, and the Vite port with values derived from the
  checkout path. The data directory is `~/.bb-dev/<checkout-instance>/`, where
  the instance id is the sanitized checkout path relative to your home
  directory plus a short hash. The server and Vite bind to loopback; an
  explicit `BB_DEV_APP_HOST` overrides the Vite listener, and remote HTTP dev
  through it also needs `BB_SERVER_BIND_HOST=0.0.0.0` for realtime updates.
  It defaults `BB_SKIP_ONBOARDING` to `1`, so new instances skip the first-run
  setup screen; set `BB_SKIP_ONBOARDING=0` to retain setup or replay it from Settings.
- `pnpm start:worktree` loads the same cascade and checkout-specific data
  directory and ports, builds production artifacts, and serves the bundle from
  the main server (no Vite or hot reload). Telemetry stays disabled and
  first-run setup is skipped, as with `pnpm dev`. Its data
  directory, ports, inherited skills, listener host, and telemetry policy take
  precedence over that instance's `config.json` or `env.json`.
- `pnpm start:worktree-remote` does the same but binds the main server to
  `0.0.0.0`; protect the port with a trusted network boundary.
- `pnpm start` loads `.env`, `.env.local`, `.env.production`, and
  `.env.production.local`, and uses the packaged launcher policy with build
  outputs from `apps/app`, `apps/server`, and `apps/host-daemon`.
- `--dryrun` on `pnpm start` or `pnpm start:worktree` prepares through Turbo,
  prints the resolved ports and paths, and exits without starting services or
  migrating data.

`pnpm dev` injects `BB_DEV_CONNECT_BASE_URL=http://bb.localhost:<worktree-cloud-port>`
(`pnpm dev --staging` injects `https://vibecodethis.site`). With
`NODE_ENV=development`, the bb account plugin uses it as the sign-in default
and the connect plugin for its signed-out dashboard link. It is
launcher-managed, not a `bb-app config` setting, and packaged builds keep
`https://getbb.app`.

`pnpm bb`, `pnpm bb:dev`, and `pnpm reset` wrap `@bb/scripts` and force
`NODE_ENV` to the intended mode. `pnpm reset` and `pnpm reset:dev` clear
bb-managed state in a data directory, not provider credentials.

`BB_PROVIDER_BRIDGE_RECORD_DIR=<dir>` in the host daemon's environment records
every provider bridge's wire traffic as NDJSON under
`<dir>/<providerId>/<threadId>/`; it is off by default and never reaches a
provider child. Recordings can contain secrets; redact them with
`scripts/provider-recordings/redact.mjs` before sharing. See
[provider-bridge-protocol.md](provider-bridge-protocol.md).

App builds, the app dev server, and app tests cache React Compiler output at
`<git-common-dir>/bb-cache/react-compiler`; it has no configuration and can be
deleted while none of them runs. At most once a day, the first of them to start
removes entries written more than 30 days ago, in a background process.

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

## App links

Explicit Markdown links such as `[Review note](reflect://note/Project%20X)`
and links plugins open through `navigate.openUrl` open in their apps, for
example `linear://` and `slack://`. Bare custom-scheme text is not auto-linked.
The shared web UI asks before opening an app on the viewing device; choose
Always allow to remember that URL scheme. All clients save approvals in
localStorage for this BB site on this device. They do not sync between devices,
browsers, app profiles, or server addresses. Settings → General → Links → App links lists
saved schemes; the trash button next to a scheme revokes it.
The Plugin SDK can list and revoke through the same implementation; it cannot
grant approval. There is no server-side or local-desktop-profile approval store.

Desktop and mobile validate the URL again and hand it to the OS after the web
UI approves it. Native code does not show a second confirmation or store
permissions. Failed native launches do not save new approvals. Resetting
approvals invalidates pending remember choices. Old native clients show an
update message. Web browsers control their own handoff and may show a second
prompt; BB cannot reliably detect missing apps in a browser. Executable web
schemes, local-file launch schemes, and reserved editor-action schemes remain
blocked.

## Desktop quit confirmation

Desktop quit confirmation is controlled by the server-backed general setting
`confirmDesktopQuit` (default `true`), the Settings → General → Ask before
quitting switch. The desktop app reads it from its own bundled server, so the
switch appears only in the desktop app while the window shows that server
(This Mac or This Computer). Web clients, and desktop windows showing another
server, do not show it.

When quitting would stop the bundled runtime and agents are working on it, a
native dialog says how many agents are working on this computer's bb server and
offers Quit anyway, Cancel, and Don't ask again. This still applies after
Choose server… switches the window to another server, because the bundled
runtime keeps running. Quitting covers ⌘Q, the app menu, and Dock → Quit on
macOS, and closing the last window on Windows and Linux. Cancel keeps the
window and runtime open. Don't ask again saves `false` on the bundled server
only when Quit anyway is chosen. Logout, system shutdown, and updater restarts
bypass this dialog. Attached servers are not stopped by desktop quit and do not
trigger the warning.

Set it with `bb settings general confirmDesktopQuit false` (or `true` to
restore) against the desktop's bundled server, or pass the current general
settings with `confirmDesktopQuit: false` to `sdk.system.updateGeneralSettings`.
