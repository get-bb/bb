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
                                 Running plugins receive changes live; a
                                 plugin waiting for configuration retries
  bb plugin logs <id> [-n N] [-f]  Print (or follow) a plugin's log: bb.log
                                 output plus its load, handler, service and
                                 host-worker failures
  bb plugin run <id> [args...]   Run a plugin command explicitly (also works
                                 when a core command owns its name)
  bb plugin services [--json]    Services that plugins provide to each other:
                                 the plugins that can provide each one and the
                                 active one
  bb plugin use <service> <plugin-id>
                                 Choose which plugin provides a service.
                                 `default` goes back to bb's choice
  bb plugin call <service> <member>
                                 Call a method or read a state of a service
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
- MCP connections (builtin, off by default): connect an MCP server to bb once
  and agents in any thread can use its tools. Run
  `bb plugin enable bb--mcp-gateway`, then `bb mcp-gateway add <url>`; see the
  `mcp-gateway` skill. Disabling it keeps the stored connections.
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
- AI services (builtin): picks which AI service writes thread titles and
  commit messages and turns speech into text. `bb settings ai-services`; turning
  it off turns off all three. Another plugin can take its place:
  `bb plugin use ai-services <plugin-id>`.
- Task dependencies (builtin, off by default): says which tasks block which on
  the task page and in the lists. Needs Tasks.
  `bb task-dependencies show|add|remove`; see the `task-dependencies` skill.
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

  bb plugin new <name> [--preview-api]
                                 Scaffold ./bb-plugin-<name> (backend, sidebar
                                 page, `bb <name>` command, skill) and install
                                 its npm dependencies; no server required.
                                 --preview-api starts on @get-bb/plugin, the
                                 new API, instead of @get-bb/plugin-sdk
  bb plugin doctor [path] [--json]  Check local entries, dependency placement
                                 and version floors
  bb plugin graph [--json]       Show active and waiting plugins, and the
                                 services they provide, need and lack
  bb plugin install .            Register the directory in place
  bb plugin dev [path]           Watch sources, rebuild, and reload the
                                 installed plugin on every save
  bb plugin build [path]         Compile the plugin into dist/; no server
                                 required
  bb plugin types [path] [--check]  Sync the plugin's @get-bb/plugin, SDK and
                                 shimmed-package versions to this bb, put
                                 each in the right dependency field and
                                 raise a low engines.bbPluginSdk; --check
                                 only reports what is out of date
  bb plugin migrate [path] [--yes]  Move a plugin that vendors types/ to the
                                 @get-bb/plugin-sdk npm package
  bb plugin migrate --api [path] [--yes] [--json]
                                 Move a V1 plugin to the new API preview:
                                 add the package, rewrite component imports
                                 that only changed name, and list every other
                                 call as file:line with its replacement
  bb plugin publish --check [dir] [--source github|npm] [--offline] [--json]
                                 Check a plugin against the public
                                 marketplace's listing rules and print the
                                 exact steps to get listed. Never pushes,
                                 tags, or publishes; exits 1 on errors.
                                 --offline skips the live catalog, GitHub,
                                 and npm lookups

The new plugin API (preview)

`bb plugin new` writes plugins on @get-bb/plugin-sdk (the bb.* API), and that is
what to use. The next API, @get-bb/plugin, is a preview that still changes; try
it with --preview-api. A plugin names the services it needs, bb puts each one on
ctx, and bb removes everything the plugin did when it stops:

  import { Threads } from "@get-bb/plugin";
  import { definePlugin } from "@get-bb/plugin/server";

  export default definePlugin({
    inject: [Threads],
    settings: { text: { type: "string", label: "Text", default: "Continue" } },
    apply(ctx) {
      ctx.on("threads/idle", ({ thread }) =>
        ctx.threads.send(thread.id, ctx.settings.text));
    },
  });

  inject      services to wait for. optional plus ctx.inject([X], child => …)
              uses a service only while it is available
  settings    a change applies the plugin again. live: true reads the new
              value in place; required: true waits until it has a value
  ctx.on      listen to an event, or answer a hook such as
              threads/beforeDispatch
  ctx.effect  start work once this version is live; return the cleanup
  ctx.provide implement a service listed in provides
  also        ctx.signal, ctx.log, ctx.pluginId

A plugin provides its own service with a contract that other plugins import:

  export const Notes = defineService("notes", {
    text: state({ id: z.string(), output: z.string() }),
    write: method({ id: z.string(), input: z.object({ text: z.string() }) }),
    written: event(z.object({ id: z.string() })),
  });

Members are method, state, event, hook, slot (a place in your page) and local
(an in-process call). A member with an id takes it first. Followers of a
state read again when the provider calls refresh. Throw Refusal to say no
with a code and a message. A service with { on: "host" } runs on each
connected machine and takes the machine ID first.

App entries use definePlugin from @get-bb/plugin/app, with useService,
useObserve, useMutation, useRefresh and Outlet. bb's components and hooks are in
its services: inject Ui and draw <Ui.Markdown content={text} />. Your own service
can have them too, with component and reactHook. bb refuses
@get-bb/plugin/bb-only in an installed plugin.
Test with startPlugin and fakeService from @get-bb/plugin/testing.

Declare @get-bb/plugin in dependencies, because Git installs leave out
devDependencies, and set engines.bbPluginSdk to >=0.6.354. Doctor, build and
publish --check test both.

Plugins on the bb.* API keep working without a rebuild. `bb plugin graph` shows
which services each server entry on @get-bb/plugin provides, needs and lacks;
plugins.list in the SDK has the same.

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

## Use plugin services

A plugin can provide services that other plugins, the app and the CLI call. `bb plugin services [--json]` lists each service with its version, its members, the plugins that can provide it and the active one. A plugin that waits for a missing service or setting, or stands by because another plugin is active, says so in `bb plugin list`.

A plugin also waits when the provider's version of the service does not fit: `Waiting for tasks ^2.1 (found 1.4)`. Update the provider, or choose another one. When several plugins provide a service and none is in use, bb does not pick one: `Waiting for tasks (choose acme-tasks or tasks-lite)`.

`bb plugin use <service> <plugin-id>` chooses the provider and restarts the plugins that use the service. Every plugin keeps its old version if one of them fails to start. The choice survives restarts; `bb plugin use <service> default` clears it.

`bb plugin call <service> <member> [--id <id>] [--input <json> | --input-file <json-path>] [--host <machine-id>]` calls a method or reads a state and prints the result as JSON. Pass `--id` when the member takes an ID, such as `bb plugin call provider-retry decision --id <thread-id>`. A service that runs on machines needs `--host`. SDK: `plugins.listServices()`, `plugins.chooseService({ service, pluginId })` and `plugins.callService({ service, member, id, input, hostId })`.

## Inspect plugin RPC

`bb plugin rpc list [plugin-id] [--method <exact-name>] [--json]` lists discoverable methods from running plugins, optionally restricted to one plugin. `bb plugin rpc inspect <plugin-id> [method] [--json]` dumps registration and method descriptions plus input/output JSON Schemas. Copy the relevant schema into your consumer and call the existing plugin RPC endpoint. Discovery is opt-in advertising, not access control; method names may carry versions such as `provider-usage.v1.listResources`.

`bb plugin rpc call <plugin-id> <method> [--input-file <json-path>] [--json]` invokes a method using server-side schema validation. Omitting the input file sends JSON null. Input files avoid putting sensitive values in command arguments. Handler refusals print their code and message and exit non-zero: `forbidden` (403), `not_found` (404), `conflict` (409), or `invalid` (422).

### Background updates

`bb plugin update <id> --yes` starts a server job and waits by polling, so the activation stability check does not hold one HTTP request open. Add `--no-wait` to return immediately. Use `bb plugin update-jobs [job-id] --json` for progress and results, including automatic rollback. Queued/running updates continue after the CLI or app disconnects. Finished jobs remain for ten minutes; jobs do not survive server restarts. Running updates cannot be cancelled midway through activation.

SDK: `plugins.applyUpdate({ pluginId })` waits; `plugins.experimental_startUpdate({ pluginId })` returns the job. Inspect with `plugins.experimental_updateJobs.list()` or `.get({ jobId })`. Raw HTTP callers opt in with `Prefer: respond-async`; legacy callers still receive the completed result.
