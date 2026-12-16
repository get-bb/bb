---
kind: instruction
title: bb Guide — Plugins
summary: Command reference for installing, configuring, and running bb plugins, a summary of the bundled plugins, and the plugin authoring loop.
intent: Provide complete plugin management documentation, route each bundled plugin to its own skill, and route plugin authors to the bb-plugin-authoring skill.
editingNotes: Keep flags accurate against the CLI implementation (apps/cli/src/commands/plugin.ts, apps/cli/src/commands/marketplace.ts) and the server plugin service; a CLI test asserts every `bb plugin` and `bb marketplace` subcommand and flag appears in this chapter. Each bundled plugin gets a two-to-three-line summary here; its manual lives in the plugin's own skill. The full authoring reference is the bb-plugin-authoring builtin skill.
---
Plugin commands

A bb plugin is a TypeScript package that extends bb with server code, an
optional entry that runs on enrolled hosts, UI, agent skills and tools, and
`bb` CLI subcommands. Plugins are full-trust code.

Builtin plugins (`builtin:<name>`) ship with bb and install automatically.
Official store plugins ship with the app and install on request; third-party
plugins come from marketplaces, Git, npm, or a local path. Plugin state lives
under `<bb-data-dir>/plugins/<id>/` (SQLite database, secrets, logs).

  bb plugin search <query>       Search the store: the bundled official
                                 plugins plus every registered marketplace.
                                 Matches id, name, description, category,
                                 marketplace, or tag; entries with the same id
                                 and source in several marketplaces share one
                                 row. Status shows installed, compatible,
                                 requires newer bb, or `id in use by <source>`
  bb plugin install <entry>      Install an official plugin by name (docs,
                                 memory, tasks, github, ...),
                                 <entry-id>@<marketplace>, a Git repository
                                 URL, a local path, builtin:<name>,
                                 git:<url>[@<ref|semver-range>], or
                                 npm:<package>[@<version|tag|range>].
                                 Installs ask for confirmation; --yes skips it.
                                 --subdirectory <path> or --plugin <name>
                                 selects one plugin of a multi-plugin
                                 repository; --tag-prefix <prefix> scopes a
                                 git: semver range. Installing a local path
                                 for an id already installed from another
                                 path moves it and keeps its settings.
                                 Installs run one at a time as server jobs
                                 that continue if the CLI or app disconnects;
                                 a repeat request joins the active job.
                                 --no-wait starts the job and prints its id
  bb plugin install-jobs         List queued, running, and recently finished
                                 installs (--json for the jobs)
  bb plugin cancel-install <job> Cancel an install: a queued job is dropped;
                                 a running job stops its download or build
                                 and installs nothing, unless it already
                                 started registering, which then finishes
  bb plugin outdated             Check installed plugins for compatible
                                 updates (--json for raw results), including
                                 newer releases blocked by engine ranges and
                                 releases outside the saved version range
  bb plugin update <id> | --all  Apply compatible updates for one plugin or
                                 every tracking plugin. Same confirmation as
                                 install (--yes skips; non-TTY refuses
                                 without --yes)
  bb plugin update <id> --range <range>
                                 Change one plugin's saved version range and
                                 install the newest compatible release it
                                 admits; settings, secrets, schedules, and
                                 data are kept
  bb plugin list                 Status, services, schedules, handler timings,
                                 contributed CLI commands, and `offered by`:
                                 the source that keeps the plugin at its
                                 release (bb for builtin and official store
                                 plugins) and whether it installed the plugin
                                 automatically or you did. `bb status`
                                 also names enabled plugins that are
                                 incompatible, failed, or missing
  bb plugin source <id> [--json] Requested and resolved source, subdirectory,
                                 semver range and resolved tag, engine ranges,
                                 install time, and recent activation history
  bb plugin enable|disable <id>  Load or unload an installed plugin. A
                                 builtin you never toggled follows bb's
                                 default; an explicit choice persists across
                                 releases. Enable exits 1 with the load error
                                 when the plugin does not start
  bb plugin safe-mode [on|off]   Show or change safe mode. `on` stops every
                                 plugin you installed (official store plugins
                                 included) without changing its enabled
                                 setting; builtins keep running. `off`
                                 restarts them and exits 1 if any fail.
                                 Installs and updates of stopped plugins are
                                 refused until it is off
  bb plugin reload [id]          Restart plugins on their current sources.
                                 Exits 1 when one does not come up (the
                                 previous instance is kept or degraded)
  bb plugin config <id> [set <key> <value> | unset <key>]
                                 Show or change a plugin's declared settings.
                                 Running plugins receive changes live unless
                                 the setting says it restarts the plugin.
                                 A plugin waiting for configuration retries
                                 once its required settings are available
  bb plugin logs <id> [-n N] [-f]  Print (or follow) a plugin's log: bb.log
                                 output plus its load, handler, service and
                                 host-worker failures
  bb plugin run <id> [args...]   Run a plugin command explicitly (also works
                                 when a core command owns its name)
  bb plugin token <id> [--rotate]  Print the token for a plugin's
                                 token-authenticated HTTP routes; --rotate
                                 replaces it
  bb plugin remove <id>          Uninstall and delete the plugin's settings,
                                 secrets, stored files, and schedules (local
                                 path sources stay on disk). bb remembers the
                                 removal and does not install the plugin
                                 automatically again until you install it
  bb plugin prune [--dry-run]    Delete cached git:/npm: plugin versions no
                                 installed plugin uses (left by earlier bb
                                 releases, rolled-back updates, or
                                 interrupted operations) and leftover cache
                                 directories, and print what was freed.
                                 Updates and removals already delete what
                                 they replace. Never touches a running
                                 version or a local path source. Also in the
                                 command palette

  bb marketplace add <source>    Add a marketplace from an https manifest URL,
                                 git:<url>[@<ref>], or path:<directory>.
                                 Adding a marketplace installs nothing. For a
                                 git: source, --subdirectory <path> reads
                                 marketplace.json from that directory of the
                                 repository instead of its root
  bb marketplace list            Name, source, entry count, and last refresh,
                                 or "disabled" (--json for raw rows)
  bb marketplace refresh [name]  Re-read one catalog or all of them. Never
                                 installs, updates, or runs plugin code; a
                                 failed refresh keeps the last valid catalog
                                 and exits non-zero
  bb marketplace remove <name>   Forget a marketplace. Plugins installed from
                                 it keep running as direct installs and keep
                                 updating from their recorded source.
                                 bb-official and bb-community cannot be
                                 removed
  bb marketplace disable <name>  Turn a marketplace off but keep it listed:
                                 bb stops refreshing its catalog (no network
                                 requests) and leaves its plugins out of
                                 search and installs. Installed plugins keep
                                 running and update from their recorded
                                 source. Works for bb-community and added
                                 marketplaces; bb-official cannot be disabled
  bb marketplace enable <name>   Turn a disabled marketplace back on and
                                 refresh its catalog

Installed plugins and their settings also appear under Settings → Installed
plugins.

Plugin CLI commands

A plugin can register one top-level `bb` subcommand (for example
`bb github …`); run it like any core command. Core command names win on a
collision, and `bb plugin list` then shows the `bb plugin run <id>` form.
Inside agent threads the generated `plugin-commands` skill lists every
available plugin command. Most plugin commands accept `--json` and `--help`.

Bundled plugins

Each bundled plugin documents its commands and behavior in its own skill.

- Prompt Library (builtin, disabled by default): enable with
  `bb plugin enable bb--prompt-library`. Open **+ → Prompts…** or press
  **Ctrl+R** to search, preview, star, and insert prompts. Its commands and
  behavior are documented in the `prompt-library` skill.
- Custom instructions (builtin): up to 4,096 characters saved under
  Settings → Custom instructions are added to every agent task on this host.
  `bb instructions get`, `bb instructions set <text...>`, and
  `bb instructions clear`.
- Account Pooler (builtin, off by default): pools Claude and Codex accounts
  behind the bb server with quota-aware failover. Run
  `bb plugin enable account-pool`, then `bb pool account add`,
  `bb pool status`, and `bb pool routing`; see the `account-pool` skill.
- Keep Awake (builtin): prevents idle sleep on selected macOS and Windows
  hosts while bb runs; closing the lid still sleeps.
  `bb keep-awake status|enable|disable [--json]`, `bb keep-awake hosts all`,
  or `bb keep-awake hosts <host-id>...`.
- GitHub Star (builtin): asks once for a GitHub star after more than five
  prompts. `bb plugin disable bb--github-star` stops it from asking.
- Server switcher (builtin, off by default): a Servers item in the sidebar
  footer of bb Desktop and the mobile app to switch servers, add one, or sign
  in to bb Connect. `bb plugin enable bb--server-switcher` adds it.
- Concurrency limit (builtin): caps running threads overall and per host.
  `bb concurrency-limit status|global|host`; see the `concurrency-limit`
  skill.
- Provider usage (builtin): shows provider usage limits for each machine and
  Account Pooler pool in a sidebar footer panel; see the `provider-usage`
  skill.
- Provider retry (builtin): queues an automatic retry after provider
  overloads, server or connection errors, and subscription-window limits.
  `bb provider-retry status|explain|retry|cancel`; see the `provider-retry`
  skill.
- Thread list (builtin): owns the sidebar's layout preferences, synced to
  every window. `bb thread-list prefs list|get|set|reset`; see the
  `thread-list` skill.
- Push notifications (builtin): notifies mobile, web, and desktop clients
  when a thread needs attention.
  `bb push-notifications status|list|add|remove|test|thread`; see the
  `push-notifications` skill.
- Secrets (builtin): `bb secret request <NAME...> --write-env <path>` collects
  credentials through a secure form into a dotenv file without exposing them
  to the agent; see the `secrets` skill.
- Inline previews (builtin): shows an HTML page inline in a reply, from a
  fenced `inline-vis` code block or a `::inline-vis{file="demo.html"}`
  folder or thread-storage file; see the `inline-vis` skill.
- MCP server (builtin, disabled by default): `bb plugin enable bb--mcp` lets
  ChatGPT, Claude, or another MCP client control this bb; an approved app can
  run any `bb` command. `bb mcp status|clients|revoke`; see the `mcp` skill.
- Storage & retention (builtin, disabled by default): enable with
  `bb plugin enable bb--storage-retention`. Owns thread retention policies
  and machine storage cleanup through its sidebar panel and `bb storage`
  commands; see the `storage-retention` skill.
- Automations (builtin): recurring or one-shot agent prompts and stored
  server scripts. `bb automation create|list|show|update|pause|resume|run|runs|delete`;
  see the `automations` skill.
- Workflows (builtin, off by default): durable JavaScript orchestration of
  worker threads. Run `bb plugin enable workflows`, then
  `bb workflows validate|run|status|history|list|stop`; see the `workflows`
  skill.
- Memory (official, `bb plugin install memory`): durable cross-provider
  agent memory. `bb memory catalog|search|get|add|update|forget|history`;
  see the `memory` skill.
- Docs (official, `bb plugin install docs`): document vaults with a
  pull/edit/push loop and reviewable proposals.
  `bb docs vaults|list|read|pull|status|push|propose`; see the `docs` skill.
- Tasks (official, `bb plugin install tasks`): a task tracker with agent
  delegation. `bb tasks show|list|comment|update|attach`, and
  `bb tasks --help` for the rest; see the `tasks` skill.
- Modal sandboxes (official, `bb plugin install environment-modal-sandbox`):
  reusable Modal cloud machines. `bb modal account inspect`,
  `bb machine create --provider modal-sandbox`, and `bb modal image|sandbox`;
  see the `modal-sandboxes` skill.
- Tailscale (official, `bb plugin install tailscale`): reach this bb at
  `https://<machine>.<tailnet>.ts.net` through Tailscale Serve, set up in one
  click, and offer that address as the `tailscale` machine access provider.
  `bb tailscale status|setup|teardown [--json]`; see the `tailscale` skill.

Multi-plugin repositories

One repository can hold several plugins, each an ordinary plugin directory
with its own package.json. An optional `.bb/plugins.json` collection manifest
indexes them:

  {
    "$schema": "https://getbb.app/schemas/plugins.schema.json",
    "schemaVersion": 1,
    "name": "acme-plugins",
    "plugins": [
      { "name": "sidebar", "source": "./plugins/sidebar" },
      { "name": "status", "source": "./apps/status" }
    ]
  }

Every source is a repository-relative directory starting with "./"; absolute
paths, "..", the repository root, duplicate names, and unknown fields are
rejected. The file is an index only: identity, branding, entry points, and
engine ranges stay in each plugin's manifest.

  bb plugin install git:github.com/acme/repo@main --plugin sidebar
  bb plugin install git:github.com/acme/repo@main --subdirectory plugins/sidebar
  bb plugin install path:/work/repo --plugin sidebar

--subdirectory works without a collection manifest; --plugin resolves a name
from .bb/plugins.json. When a repository with a collection manifest is not a
plugin itself and neither flag is given, the install fails and lists the
entry names. bb records the subdirectory, so outdated, update, and remove
work per plugin.

Marketplaces

`bb-official` lists the plugins bundled with the app. It reads a local catalog
and never uses the network; install its entries by bare name or qualified name
(`bb plugin install docs` or `bb plugin install docs@bb-official`). An app
update also updates the bundled copy.

`bb-community` lists public plugins that live outside the app bundle; BB does
not review them. bb reads it from
https://getbb.app/marketplace/v2/marketplace.json at startup and every two
hours. Set BB_MARKETPLACE_URL (read at startup) to override the URL. An invalid
manifest keeps the last valid catalog. `bb plugin search` shows install counts
that bb measures through anonymous telemetry, so they undercount; third-party
marketplaces have none. Builtins show "Built in", and a plugin under 25
installs that was published in the last 30 days shows "New".
`bb plugin search --json` returns the raw `installs`, `installedByDefault`,
and long-form `overview` fields. `bb marketplace disable bb-community` stops
those requests and hides its plugins; `bb marketplace enable bb-community`
brings them back.

Anyone can host a third-party marketplace:

  bb marketplace add https://plugins.acme.dev/marketplace.json
  bb marketplace add git:github.com/acme/bb-marketplace@main
  bb marketplace add git:github.com/acme/agent-plugins@main --subdirectory bb
  bb marketplace add path:/work/acme-marketplace

--subdirectory follows the same path rules as `bb plugin install
--subdirectory`; bb reads marketplace.json and relative icons from that
directory on every refresh. `source.git.subdir` in a catalog entry stays
relative to the repository root. bb downloads an https icon once per URL, so
publish a changed icon under a new URL.

The manifest `name` is the marketplace identity; duplicates and the reserved
`bb-official` and `bb-community` names are refused. Install an entry of a
specific marketplace with <entry-id>@<marketplace>:

  bb plugin install thread-hover-cards@acme-plugins

A bare id resolves across every marketplace: one match installs, and several
matches with the same source (normalized Git URL and subdirectory, or npm
package and registry) install from the highest-ranked marketplace (bundled,
then bb-community, then the rest by name), using its ref or version range.
Matches with different sources fail and list the id@marketplace choices. A
plugin installed from any of those same-source listings counts as installed
for all of them, and the store shows one listing with a picker for which
marketplace to install from. Other source forms bypass
catalog resolution. Before installing from bb-community or a third-party
marketplace, bb shows the marketplace, the entry's author, and the true source,
including the exact release tag and commit a range lands on. `--yes` skips the prompt, not the
resolution, and the install is refused if the listing or resolved commit
changes after confirmation. Settings → Marketplaces manages the same
list. To publish a marketplace, see the bb-plugin-authoring skill.

Updates and pinning

bb checks tracking sources every six hours. With the `pluginUpdates`
experiment on (`bb settings experiment pluginUpdates true`, on for early
adopters), Settings → Updates checks again when it opens, lists each compatible
update with an Update button and Update all, shows candidates blocked by
engines.bb or engines.bbPluginSdk with the reason, and the sidebar updates
badge counts plugin updates. Updates are never applied automatically: `bb plugin outdated` checks on
demand and `bb plugin update` applies compatible candidates. Reinstalling an
installed managed plugin is refused; use `bb plugin update`. A failed
activation restores the previous version and leaves the failure visible.

Exact npm versions, Git tags and commits, path sources, and bundled official
plugins are pinned. npm ranges, dist-tags, and omitted specs, omitted Git refs
(the default branch), Git branches, and Git semver ranges track compatible
updates. Change a pinned git:/npm: source with `bb plugin remove` (which
deletes settings, secrets, stored files, and schedules) and a fresh install. Edit a local
path plugin in place and `bb plugin reload <id>`, or move it with
`bb plugin install path:<new dir>`; both keep its configuration. Before bb
deletes a thread's storage folder or removes a bb-managed folder (such as
a worktree), it copies any path plugin installed from inside it to
<dataDir>/plugins/<id>/preserved-source and moves the plugin there, keeping
its configuration. Such a plugin carries a `sourceNotice` that says so;
`bb plugin install` and `bb plugin list` print it as `note:`, and the app shows
it in the install toast and on Plugin details.

Managed git:/npm: installs refuse engines.bb and engines.bbPluginSdk
mismatches, manifest and artifact identity mismatches, and ids reserved by
bundled plugins. Git and path installs build the plugin on install (git
sources need `git`; bb ships its own npm), and a build failure fails the
install. npm packages must ship their prebuilt app and host bundles.

Git semver ranges

A git source can track releases over the repository's tags:

  bb plugin install git:github.com/acme/repo@^1.2.0
  bb plugin install git:github.com/acme/repo@semver:^1.2.0
  bb plugin install git:github.com/acme/repo@^1.2.0 --tag-prefix notes/

bb keeps tags named [<tag-prefix>]vX.Y.Z and installs the highest one the
range allows. Prereleases are excluded unless the range names one. Without
--tag-prefix tags are repository-wide (v1.2.3); with it they version one
plugin (notes/v1.2.3).

bb records the selected tag and its commit. If that tag later points at
another commit, bb refuses it and names both commits; remove and reinstall
the plugin to accept the new commit.

Releases outside the saved range

bb saves a plugin's range at install and updates only within it; on 0.x a
caret range admits patches only (`^0.2.0` stops before 0.3.0). Each update
check also reports one newer release outside that range, for git semver and
npm range sources. A plugin installed from a marketplace is offered only a
release its entry's current range admits, and that range is proposed; if the
marketplace no longer lists the plugin, none is offered. A plugin from a removed
or disabled marketplace is offered its newest stable release instead. Other plugins are
offered their newest stable release with `^<version>`. Pinned sources are never
offered one, and --range still takes any release you choose. `bb plugin outdated` prints the release, the
proposed range, whether it may break (a new major, or a new minor on 0.x),
and the command to take it:

  bb plugin update theme-toggle --range '^0.3.0'

bb never applies these on its own: `bb plugin update --all` and Update all
skip them. With --range bb confirms the release it checked and refuses one
that changed since, a range with nothing newer, or a downgrade. It keeps the
engines checks and the same snapshot and rollback as any update; a failed
activation restores the previous release and range. Plugin details and the
installed list show it with a Review action that names both ranges.

A bare spec that reads as a range (`^1.2.0`, `1.x`, `>=1 <2`) resolves over
tags only when no branch or tag has that literal name; when one does, the
install fails and asks you to choose `@semver:<range>` or `@ref:<name>`. Bare
version tags such as `v1` and `v1.2.3` are always the literal tag.

Authoring a plugin

  bb plugin new <name>           Scaffold ./bb-plugin-<name> (backend, sidebar
                                 page, `bb <name>` command, skill) and install
                                 its npm dependencies; no server required
  bb plugin new <name> --next    Opt the todo server and app into SDK Next
  bb plugin new <name> --services  Private service server and settings UI;
                                 no install. Requires a local @get-bb/plugin
                                 tarball and matching bb. Not --next.
                                 Run npm test for an offline provider check.
  bb plugin doctor [path] [--json]  Check local entries, SDK dependency
                                 placement and detected Next minimum
  bb plugin call <contractId> <member> [--id <id>]
      [--input <json> | --input-file <path>] [--provider <pluginId>] [--json]
                                Run an owner-facing operation listed by
                                `bb plugin graph`. Pass a resource ID
                                separately from any JSON input. --provider
                                refuses a different selection; it does not
                                switch providers. A failed method can have
                                side effects. Check state before retrying.
  bb plugin use <contractId> <pluginId> [--json]
                                Choose a server service provider. Use the
                                installed ID from `bb plugin graph`, not a
                                package version. A failed switch keeps the
                                previous choice. No data is copied.
  bb plugin graph [--json]       Show active and waiting server Contexts,
                                 services they provide, require and lack,
                                 and the selected providers' user operations.
                                 Service entries also show why they wait
                                 and which setting changes restart them.
                                 JSON: waitingReason and restartSettings
                                 when applicable. No setting values.
  bb plugin graph --legacy       Filter to explicit @bb/legacy dependencies
  bb plugin install .            Register the directory in place
  bb plugin dev [path]           Watch sources, rebuild, and reload the
                                 installed plugin on every save
  bb plugin build [path]         Compile the plugin into dist/; no server
                                 required
  bb plugin build [path] --services
                                 Read services.json and stage the compiled
                                 plugin in .bb-preview/package
  bb plugin types [path] [--check]  Sync the plugin's SDK and shimmed-package
                                 type pins to this bb; keep the SDK in
                                 dependencies when an entry needs its own
                                 SDK install; --check reports stale pins
                                 and the wrong dependency field. Without
                                 --check, raise low detected Next floors
  bb plugin migrate [path] --services --dry-run [--json]
                                 Review service imports, wire aliases and
                                 behavior changes by entry. No plugin runs
                                 and no files change. Do not add --yes.
  bb plugin migrate [path] [--yes]  Move a plugin that vendors types/ to the
                                 @get-bb/plugin-sdk npm package
  bb plugin publish --check [dir] [--source github|npm] [--offline] [--json]
                                 Check a plugin against the public
                                 marketplace's listing rules and print the
                                 exact steps to get listed. Never pushes,
                                 tags, or publishes; exits 1 on errors.
                                 --offline skips the live catalog, GitHub,
                                 and npm lookups

Private services preview (not published)

  bb plugin new hello --services
  cd bb-plugin-hello
  npm install --include=dev /path/to/get-bb-plugin-0.0.0-next.0.tgz
  npm run build
  bb plugin install ./.bb-preview/package
  bb plugin graph
  bb plugin call example/hello current

Use only a trusted tarball and review the starter scripts before running.
The build compiles the contracts and writes services.json before calling
bb plugin build --services. It replaces the generated package, not the
source. Edit the message in the plugin's settings and read it again with
the CLI. Keep a copy of the last good package; rebuild and reload hello,
or restore the copy to the same path and reload. Don't use plugin dev or
plugin types for this preview.

To assess existing source, run bb plugin migrate . --services --dry-run.
Review every suggested import and alias. The report does not infer user
authority, register a service, translate discovery into a generic grant,
or replace a tag with an event. Preserve old callers. Decide on registry,
settings restart behavior, refresh scope and cleanup before changing code.

SDK Next is opt-in per entry. The --next starter uses Valibot for RPC
schemas; the default starter still uses Zod. Both implement Standard Schema.
With SDK 0.6.270+, bb converts supported synchronous Valibot schemas for
RPC discovery on the server. Value imports from @get-bb/plugin-sdk/next
are bundled from dependencies; Git installs omit devDependencies. Doctor,
build and publish --check compare the declared SDK and engines.bbPluginSdk
against detected helpers, not every API call. Review the floor for indirect
uses. After install, read the same graph from (await sdk.plugins.list()).plugins:
each optional context has state, provides, requires and missing. Optional
lookups, remote calls and app slots are not required service edges.

In SDK 0.6.272+, import core tokens from @get-bb/plugin-sdk/next and
declare them in each entry. For example, inject: { cli, storage, bb: legacy }
provides ctx.cli, ctx.storage and ctx.bb. Server tokens are cli, logger,
settings, storage and legacy. Apps can request slots, threads (0.6.324+) and legacy. Hosts
can request paths on the worker and legacy on each invocation. The
legacy token is never implicit. Look for @bb/legacy in the server graph;
older built helpers may have implicit access without declaring it.

SDK 0.6.324+: inject hosts. Use ctx.hosts.list(), ctx.hosts.get(id) and ctx.on('host/changed', listener) for machine changes and reconnects. Return the disposer from a scoped effect.
In an app, useObserve(ctx.hosts.observe(id)) reads a host from the live host list. Only ready snapshots have non-null data.

SDK 0.6.324+: inject environments. Use ctx.environments.list({ limit: 20 }) and ctx.environments.repos(id). Creation requires hold: "plugin" or "user"; the caller provides no plugin ID.
In an app, useObserve(ctx.environments.observe(id)) reads the existing live detail cache. Ready data is the environment record, not the legacy hook's display labels.

SDK 0.6.324+: inject projects. Use ctx.projects.list({ includePersonal: true }) and ctx.projects.get(id) for one project. Branches require a hostId; choose at most one hostId or environmentId for routed file reads.
In an app, useObserve(ctx.projects.observe(id)) reads project data from the project list, including the personal project.

SDK 0.6.323+: Grant agent/configure and agent/instructions individually in inject. Use ctx.on('agent/configure', session => ({ skills: [...] })) for per-session selection and ctx.on('agent/instructions', ({ projectId }) => text) for dynamic instructions. One synchronous listener per owner and event. Return null for no dynamic text.

SDK 0.6.283+: Register ctx.agents.tool({ name, description, input, execute }) on the server. Use a Valibot object or another Standard Schema v1 validator with input JSON Schema export. The handler gets validated output and a call signal scoped to invocation and plugin lifetime.

SDK 0.6.323+: Use ctx.agents.toolSource({ list, execute }) to list tools synchronously per session. Treat dynamic input as unknown and validate it when executing. Grant agent/mcpServers and use ctx.on('agent/mcpServers', session => servers). Return null to opt out.

SDK 0.6.324+: Inject providers. Use ctx.providers.catalog() for registered providers or ctx.providers.list({ environmentId }) for availability. Pass the provider ID first to models, state, usage and setEnabled. Model reads accept a host plus optional project or an environment, never both.

SDK 0.6.323+: Register providers in the server entry with ctx.providers.register(declaration). Choose placement and use serverBridge only for server placement. Registration follows the plugin lifetime. Grant provider/environment and provider/environmentHealth separately. Use ctx.on('provider/environment', resolve, { providerId }) and the same filter for health. Only contributors for this provider are eligible.

SDK 0.6.324+: Inject providers in an app entry. Read the directory with useObserve(ctx.providers.observe()) or use useObserve(ctx.providers.models(id, route)) and similarly state and usage. Snapshots are read-only; provider mutations and registration are server-only.

SDK 0.6.288+: Inject { navigation: navigate } with navigate from /next/app. Use ctx.navigation.toThread(id), toProject, toPluginPanel, toSettings, toPluginManagement, openUrl, threadHref or settingsHref. The navigation token remains the panel registration target.

SDK 0.6.289+: Inject composer from /next/app. ctx.composer.open({ initialPrompt, focusPrompt: true }) opens a draft without sending a turn. Use replacePrompt only to intentionally replace an existing draft. insert(parts) and focus() return false when there is no active composer.

SDK 0.6.290+: Inject workspace from /next. On the server, workspace.thread(id) binds open, pane and tabs.get/update. In the app, use workspace.observe() for the split layout, and thread(id).open(), focus() or tabs.observe() for local UI.

SDK 0.6.291+: Use sidebar and dialogs from /next/app in either entry. Server: sidebar.bootstrap(options?), sidebar.page({ cursor }), dialogs.pickFolder({ hostId, clientHostId }). App: useObserve(ctx.sidebar.observe()) for the full navigation snapshot; dialogs.pickFolder({ hostId }) resolves the local client identity and rejects unsupported or remote targets. A null path means dismissal.

SDK 0.6.292+: Share defineInteraction({ id, input, output }) from /next/app. Inject interactions from the same React-free entry on the server; request(contract, payload, { threadId, title, signal }) validates Standard Schema v1 wire data and returns a submitted value or a cancellation reason. An invalid submission rejects rather than reporting dismissal.

SDK 0.6.293+: Register the shared contract with ctx.slots.register(question, { component: Card, invalid: Fallback }). InteractionProps<typeof question> exposes validated interaction.payload, submit(value) and cancel(). On the server, inject mentions from /next/app and call mentions.register({ id, label, search, resolve }); use call.signal and return { context, images }.

SDK 0.6.294+: Inject files from /next on the server. ctx.files.onHost(hostId) binds a host without looking it up; defaultHost() explicitly requests normal SDK routing. Use read({ path, rootPath, ref }), list or listPaths. A revision needs the repository root and absolute working-tree path.

SDK 0.6.295+: A host-bound file handle also exposes write, mkdir, move, remove and createPreview. Use expectedSha256 to guard edits, null for create-only, and handle a conflict explicitly. Keep rootPath on root-scoped operations. Preview requests accept ttlMs and signal.

SDK 0.6.326+: Inject environmentProviders to register an environment or composition and recheck waiting work. Inject machineProviders separately to register a machine provider, read getResource(hostId) or bootstrap a machine with the provisioning signal. Resource reads (environments and hosts) do not grant registration.

SDK 0.6.325+: Inject http for ctx.http.route(method, path, handler, options), ctx.http.websocket(path, handler, options) and ctx.http.caller(context). Routes default to local auth. Use oauthScope only with local HTTP routes. Inject server separately for appUrl (nullable), dataDir and loopbackBaseUrl. Read loopbackBaseUrl after startup, not in apply.

SDK 0.6.324+: Inject terminals from /next on the server. list({ scope }) and create({ scope, cols, rows, start }) use thread, environment or host_path scopes. Creation returns id and initial metadata. Use get(id), rename(id, title), resize(id, size), input(id, { dataBase64 }), output(id, { sinceSeq }), restart(id) and close(id, { mode: 'if-clean' }). Restart returns a replacement session; use its new id.

SDK 0.6.324+: Inject terminals from /next in an app. useObserve(ctx.terminals.observe(id)) reads session metadata, not the PTY stream. Use output(id, { sinceSeq, limitChunks }) explicitly for bounded replay. App entries cannot send input, resize, restart or close a session.

SDK 0.6.298+: Register fileOpener from /next/app with ctx.slots.register(fileOpener, { id, title, extensions, filenames, component }). The component receives path, source with optional hostId, lineRange and Original. Inject navigate to openFilePreview, openFileExternally or openTerminal({ terminalId }) in the owning surface.

SDK 0.6.299+: Inject system from /next on the server. Read config(), version({ force: true }) or attention() with an optional signal. The primaryHostId in config may be null. Select the host explicitly before using files.onHost(id).

SDK 0.6.300+: Inject system and hosts from /next in an app. useObserve(ctx.system.observe()) reads the current config; useObserve(ctx.hosts.observe()) reads the host directory. Both use the existing app cache and release subscriptions on teardown.

SDK 0.6.301+: Inject preferences from /next. On the server, list() returns saved UI preferences. Use set({ key, value, expectedRevision }) for a guarded write; reset({ key }) resets unconditionally. In an app, useObserve(ctx.preferences.observe()) reads the shared saved snapshot.

SDK 0.6.302+: On the server inject systemSettings from /next/system separately from system reads. Use updateGeneral with a complete settings object, replaceKeyboard with the full override list, updateExperiments with a patch, or reload() to reload configuration. These commands change bb, not plugin-owned settings.

SDK 0.6.303+: Inject platform from /next/system on the server for explicit administrative operations. updates has status, apply, acknowledge, schedule, cancel and setAuto. cli has status, install, remove, skillsStatus and installSkills. mobile has downloads and releases. quitStatus() only reads desktop state.

SDK 0.6.304+: Server-only tokens from /next/system: aiServices has list, select, test and transcribe({ file, signal }); machineEnvironment has list, set, remove and replace. They are separate from system reads and platform operations. Machine environment values remain redacted on reads.






SDK 0.6.327+: Import targets such as sidebarNavigation, composerRenderer, browserToolbarAction, environmentProviderInputs and messageAction from @get-bb/plugin-sdk/next/app. Inject slots and call ctx.slots.register(target, registration). Keep page.onMessage scoped to its tab and onChange scoped to its form. Message and new-thread actions receive a panel, not the V1 SDK.

SDK 0.6.314+: Import command and threadAction from @get-bb/plugin-sdk/next/app. Inject slots and use ctx.slots.register(command, registration) or ctx.slots.register(threadAction, registration). Use keyScope: "pluginPage" for a page-only shortcut. A thread action reads { threadIds, threads } in useData and returns data for item and bulkItem.

SDK 0.6.315+: Import messageDirective and codeFenceRenderer from @get-bb/plugin-sdk/next/app. Inject slots, then call ctx.slots.register(messageDirective, { id, component }) or ctx.slots.register(codeFenceRenderer, { id, languages, component }). Treat message content as untrusted. Render Original for a fence you cannot display.

SDK 0.6.316+: Import composerCustomization and composerCommand from @get-bb/plugin-sdk/next/app. Inject slots and call ctx.slots.register(composerCustomization, { id, plusMenu, popups }) or ctx.slots.register(composerCommand, { id, title, run }). Both menu and command handlers receive { composer } for the editor handling the action. Use composer.replace(update) or composer.openPopup(id) on that handle.

SDK 0.6.317+: Import sidebarFooter from @get-bb/plugin-sdk/next/app and inject slots. Register a disclosure with ctx.slots.register(sidebarFooter, { kind: "disclosure", id, label, icon, component }) and keep its open, close and toggle controls. For a button use kind: "action" with onActivate instead of component.

SDK 0.6.320+: In state sources use watch({ input, signal, refresh }) or watch({ key, signal, refresh }). Subscribe synchronously and return cleanup. Calling refresh() schedules a reread of just this input or key. The host also reconciles after setup. Late callbacks do nothing.

SDK 0.6.319+: On the server, use ctx.inject([notes], child => { child.on("notes/changed", handle); }) for an optional local integration. Only the child restarts on provider replacement. Return synchronous cleanup from setup; call the returned stop function to detach permanently.

SDK 0.6.322+: Server decisions use the normal listener API. Grant the exact
event with inject: ["message/beforeDispatch"] then register
ctx.on("message/beforeDispatch", handler) during apply. Read submission and
queuedMessages. Return proceed, wait with a reason, or reject with a message.
For wakeups also inject threads and call await ctx.threads.queue.recheck()
after activation. Grant thread/beforePurge separately for a proceed or wait
decision before physical removal. Core retries purge automatically. Set
engines.bbPluginSdk explicitly; doctor cannot infer string grants.

SDK 0.6.318+: Server entries can read the installed ID from ctx.pluginId without injection. Register ctx.on("plugin/install", handler) for a fresh user install only, not reload, update, enable or bundled startup. Set the SDK floor explicitly for these features. Doctor checks imported helpers, not individual Context members.

SDK 0.6.313+: definePlugin from @get-bb/plugin-sdk/next selects a server by default, runtime: "app" for a UI entry or runtime: "host" for a worker. Use inject: ["threads"] to get ctx.threads. A runtime: "shared" plugin mounted with ctx.use(reader, config) only receives its declared commands and events.

Use ctx.on or ctx.once with thread/changed, project/changed, environment/changed, host/changed, system/changed or system/configChanged and the corresponding injection. connection/changed needs no product. Declare service events with defineService(key, methods, { events }). The publisher declares provides: { tasks }, calls ctx.provide("tasks", methods) and awaits ctx.emit("tasks/changed", payload). A required server reader or the owning app uses inject: { tasks } and ctx.on("tasks/changed", handler).

SDK 0.6.328+: For a plugin and its own app, defineService(":layout", methods) takes the installed plugin ID. Declare provides: { layout } and ctx.provide("layout", implementation) on the server; inject: [layout] in the app. Use an explicit owner for other consumers. A state member can declare legacyTag to keep one old whole-snapshot refresh name; new members need no tag. SDK 0.6.329+: For V1 readers grouped by a required string ID, declare legacyGroup: { name: "runs", by: "threadId" } on each matching state member. Calling refresh("active", { threadId }) preserves the runs:ID group across those views. Pass the canonical ID. Omit migration aliases for new services.

SDK 0.6.313+: Declare state({ input, output }) next to remote methods. Implement a null-input member with observable(initial), or supply { read, watch } for externally owned data. The app calls useObserve(ctx.tasks.member(input)); no request starts during render. Use defineService<Model>(key) for app-local models.

SDK 0.6.274 adds the server token background. During apply register
ctx.background.service(name, start) or ctx.background.schedule(name, cron, work).
Each attempt or cron invocation gets a fresh run.signal, run.effect and
run.sleep(ms). Sleep resolves on cancellation; check run.signal.aborted
before doing more work. Use ctx.effect for activation-wide resources.

SDK 0.6.275 adds the server token threads. In handlers or workers, call
ctx.threads.retry(threadId, { turnRequestId, sendAt, reason }) to retry
a failed turn. Pass a row from ctx.threads.queue.list({ threadId }) to
ctx.threads.queue.send(row) or ctx.threads.queue.cancel(row). A send or
retry can still return delivery: "queued".

SDK 0.6.324+: pass IDs to methods. Use await ctx.threads.get(id),
await ctx.threads.send(id, "Continue"), await ctx.threads.wait(id, { signal }),
then await ctx.threads.output(id). spawn(options) and fork(id, options)
return id and initial snapshot. Iterate ctx.threads.events.follow(id, { afterSeq, signal })
for ordered events. Use ctx.threads.queue.list(id) for one thread and
ctx.threads.queue.list(filters) for the workspace. Calls use the plugin's identity and lifetime.

SDK 0.6.324 lets app entries inject threads for read-only snapshots.
In an owned slot use useObserve(ctx.threads.observe(id)) from
@get-bb/plugin-sdk/next/react. Only status "ready" has a non-null thread.
The last unsubscribe or app unload releases the watch.

From SDK 0.6.269, share a `defineService("owner:name", methods)` declaration
and use `ctx.provide(service, implementation)` on the server. Use
`inject: { serviceName: service }` on both sides. The server gets a required
local binding; its app gets the projected client as `ctx.serviceName`.
There is no automatic RPC fallback. Methods marked `remote` or
`state` become RPC endpoints; `local` methods never cross that boundary.

SDK 0.6.321+: use `await ctx.discover(service)` to find plugins publishing
its projected method. With multiple projections, select the exact one:
`await ctx.discover(usage, { by: "listResources", signal })`. Call methods
on each returned client; use its pluginId and displayName to identify it.
`defineService("provider-usage.v1", methods)` without an owner is for
discovery only. For explicit RPC to a declared owner, use
`ctx.remote.connect(service)`. Neither operation adds a local dependency.

Mark a snapshot read with `state({ input, output })`. Publish an observable
cell or an external read source. In the app, use
`const items = ctx.serviceName.list()`. Read with
`items.getSnapshot()` and subscribe with `items.subscribe(listener)`.
Only subscribed reads stay live. Use ordinary methods for commands.
Share a model with `defineService<Model>("owner:model")`,
`ctx.provide(token, model)` and `ctx.service(token)` in app entries.

From SDK 0.6.273, inject slots and register navigation or settingsSection
from @get-bb/plugin-sdk/next/app. Use defineSlot<Props>("owner:name") for
a plugin-owned outlet. In a mounted component, @get-bb/plugin-sdk/next/react
provides usePluginContext<typeof app>(), createContextHook<typeof app>(),
useObserve(ctx.serviceName.list()) and useService(token). The owner of
the contributing component supplies its Context, not the surrounding page.
Run bb plugin new hello --next for a working example.

Getting listed on bb-community is self-service; there is no pull request.
Fill in `bbMarketplace` (a category, recommended; secondaryCategories and
screenshots, optional) and PLUGIN_OVERVIEW.md, run `bb plugin publish --check`, then
either give the public GitHub repository the `bb-plugin` topic and push a
semver tag (`vX.Y.Z`, or `<dir>/vX.Y.Z` for a plugin in a subdirectory listed
in .bb/plugins.json; the `v` is required), or keep `bb-plugin` in package.json `keywords` and run
`npm publish`. The crawler reads the newest release, never the default
branch, and the listing appears within about 30 minutes. A release of a
plugin already in the catalog updates its listing the same way. Per-source
results, with the same reason codes the check prints, are at
https://getbb.app/marketplace/index/v1/report.json.

The full authoring reference (manifest, every API surface, build and release,
testing, and getting listed) is the built-in `bb-plugin-authoring`
skill; in a checkout it lives under plugins/bb-guide/skills/bb-plugin-authoring/.
`plugins/` holds every bundled plugin and `examples/plugins/` holds reference
plugins.

## Inspect plugin RPC

`bb plugin rpc list [plugin-id] [--method <exact-name>] [--json]` lists discoverable methods from running plugins, optionally restricted to one plugin. `bb plugin rpc inspect <plugin-id> [method] [--json]` dumps registration and method descriptions plus input/output JSON Schemas. Copy the relevant schema into your consumer and call the existing plugin RPC endpoint. Discovery is opt-in advertising, not access control; method names may carry versions such as `provider-usage.v1.listResources`.

`bb plugin rpc call <plugin-id> <method> [--input-file <json-path>] [--json]` invokes a method using server-side schema validation. Omitting the input file sends JSON null. Input files avoid putting sensitive values in command arguments. Handler refusals print their code and message and exit non-zero: `forbidden` (403), `not_found` (404), `conflict` (409), or `invalid` (422).

### Background updates

`bb plugin update <id> --yes` starts a server job and waits by polling, so the activation stability check does not hold one HTTP request open. Add `--no-wait` to return immediately. Use `bb plugin update-jobs [job-id] --json` for progress and results, including automatic rollback. Queued/running updates continue after the CLI or app disconnects. Finished jobs remain for ten minutes; jobs do not survive server restarts. Running updates cannot be cancelled midway through activation.

SDK: `plugins.applyUpdate({ pluginId })` waits; `plugins.experimental_startUpdate({ pluginId })` returns the job. Inspect with `plugins.experimental_updateJobs.list()` or `.get({ jobId })`. Raw HTTP callers opt in with `Prefer: respond-async`; legacy callers still receive the completed result.
