# @get-bb/plugin-sdk

The typed facade BB plugin authors compile against. The root preserves the
complete `BbPluginApi` and `BbSdk` contract; `./app` is the frontend runtime
that `bb plugin build` replaces with BB's shared implementation.

The authoritative contracts are the exported declarations in
[`src/backend-contract.ts`](src/backend-contract.ts) and
[`src/app-contract.ts`](src/app-contract.ts). Keep author-facing guidance in
the built-in `bb-plugin-authoring` skill synchronized with those declarations.

## Context preview

The `/next` path marks the preview; its APIs use plain names without an
`experimental_` prefix. The current plugin API requires SDK 0.6.313.
Use `definePlugin` from `@get-bb/plugin-sdk/next`. Existing stable entries
and built preview bundles do not need to change. When rebuilding earlier
preview source, switch to the [plugin API](https://github.com/get-bb/bb/blob/main/docs/plugin-sdk-framework/authoring.md#migrating-an-earlier-preview-entry)
and set the plugin SDK floor to `>=0.6.313`. See the
[authoring guide](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/backend-context.md#server-context-preview)
for required and optional dependencies, cleanup, and test doubles.
SDK 0.6.322+: grant a server decision by name, for example
`inject: ["message/beforeDispatch"]`. During apply use
`ctx.on("message/beforeDispatch", handler)`. No thread commands are
granted. Read `submission` for new sends and `queuedMessages` on retries.
To wake the queue after activation, also inject `"threads"` and call
`await ctx.threads.queue.recheck()`. The separate `"thread/beforePurge"`
event holds deleted rows on wait or failure. Core retries automatically.

SDK 0.6.321+: `ctx.discover(service)` finds plugins publishing the declared
method. For multiple projected methods select one with
`ctx.discover(usage, { by: "listResources", signal })`. Each result has a
`pluginId`, a `displayName` and typed calls to that plugin. A declaration
like `defineService("provider-usage.v1", methods)` without an owner is
discovery-only. Use `ctx.remote.connect(service)` for explicit RPC to a
declared owner without a local dependency. Set the SDK floor to
`>=0.6.321` for these forms. Older compiled entries keep their bindings.

The `runtime: "host"` entry provides worker-scoped effects on
`bb.host`. The server can use `ctx.remote.host(contract)` with either a
legacy or a Context host entry. The worker still receives a v1 artifact.
The `runtime: "app"` entry adds [plugin-owned React slots](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/frontend-registration.md#frontend-context-preview)
and activation effects. Keep using `/app` for shared hooks and components.

For observed state (SDK 0.6.320+), bind a source to its own reread:

```ts
ctx.provide(repository, {
  files: {
    read: ({ environmentId, target }) => readFiles(environmentId, target),
    watch({ input, refresh }) {
      return repositoryEvents.onFilesChanged(input.environmentId, refresh);
    },
  },
});
```

The first observer starts a watch. Use `key` instead of `input` for keyed
state. The host schedules an exact reread after synchronous setup in case
the first fetch beat subscription. For an async source call `refresh()`
when ready too. Updates during a fetch cause one follow-up, not parallel
reads. Final release aborts `signal`, runs cleanup and retires the callback.
Use the publication's `refresh(method, input)` outside a watch.

Server SDK 0.6.319+: `inject: [notes]` waits for a required local provider.
Use `ctx.get(notes)` once at the point of use, or follow availability without
stopping the parent:

```ts
const stop = ctx.inject([notes], (child) => {
  child.on("notes/changed", handleChange);
});
```

Only declared service methods, on/once and a signal enter the child. Setup
can return synchronous cleanup. Withdrawal or replacement aborts the old
scope; call `stop()` to detach permanently. This does not discover RPCs.

From SDK 0.6.318, server entries can read `ctx.pluginId` and register
`ctx.on("plugin/install", handler)` without a grant. The handler runs on a
fresh user install, not on reload. See the
[server lifecycle guide](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/backend-ui-lifecycle.md#server-context-sdk-06318).

From SDK 0.6.273, inject `slots` and register core targets such as
`navigation` and `settingsSection` from `@get-bb/plugin-sdk/next/app`.
Use `defineSlot<Props>("owner:name")` for shared child outlets. Components
can use `usePluginContext<typeof app>()` or `createContextHook<typeof app>()`
from `@get-bb/plugin-sdk/next/react`. Use `useObserve` for a state snapshot or
observable and `useService` for an optional client model. See the
[React example](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/client-context.md).

From SDK 0.6.269, share one `defineService("owner:name", ...)` declaration
between entries. A provider calls `ctx.provide(service, implementation)`;
use `inject: { serviceName: service }` on both sides. The server gets a required
local binding; its app gets the projected client as `ctx.serviceName`.
There is no automatic RPC fallback. Methods marked `remote` or
`state` become RPC endpoints. `local` methods stay private to the server runtime.
See [declared services](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/backend-context.md#declared-services-and-remote-namespaces).

From SDK 0.6.270 the Next starter uses Valibot for RPC schemas. The
`/next` runtime bundles no validator. Standard Schema v1 remains the
contract, including Zod 4. For discoverable methods bb converts supported
synchronous Valibot schemas on the server, not in the app bundle.

Mark a snapshot read with `state({ input, output })`. Publish an observable
cell or an external read source. In the app, use
`const items = ctx.serviceName.list()`. Read with
`items.getSnapshot()` and subscribe with `items.subscribe(listener)`.
Only subscribed reads stay live. Use ordinary methods for commands.
Share a model with `defineService<Model>("owner:model")`,
`ctx.provide(token, model)` and `ctx.service(token)` in app entries.
See [client services](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/client-context.md).

Declare core dependencies by name, e.g. `inject: ["storage", "threads"]`.
For explicit aliases use a token map. Most tokens come from `@get-bb/plugin-sdk/next`. Import
`systemSettings`, `platform`, `aiServices` and `machineEnvironment` from
`@get-bb/plugin-sdk/next/system` (server only). Import `mentions`,
`interactions`, `sidebar`, `dialogs`, `navigate` and `composer` from
`@get-bb/plugin-sdk/next/app`. The alias is the
property on the context. Undeclared services are absent, not just hidden
from TypeScript. Already-built entries retain their bundled helpers.

| Entry  | Available tokens                                                                                                                                                                                                                                                                                                      |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server | `platform`, `machineEnvironment`, `aiServices`, `systemSettings`, `preferences`, `system`, `terminals`, `files`, `workspace`, `mentions`, `interactions`, `sidebar`, `dialogs`, `providers`, `agents`, `logger`, `settings`, `storage`, `cli`, `background`, `hosts`, `environments`, `projects`, `threads`, `legacy` |
| App    | `preferences`, `system`, `terminals`, `workspace`, `sidebar`, `dialogs`, `navigate`, `composer`, `providers`, `slots`, `hosts`, `environments`, `projects`, `threads`, `legacy`                                                                                                                                       |
| Host   | `paths` on the worker; `legacy` on the individual call                                                                                                                                                                                                                                                                |

Use `inject: { storage, bb: legacy }` for `ctx.storage` and `ctx.bb`.
Prefer narrower tokens. Inject `cli` to call `ctx.cli.register(defineCli(...))`.
Service registration, lifecycle, remote namespaces and observation remain
framework operations, not core dependencies.

From SDK 0.6.274, inject `background` on the server. Register
`ctx.background.service(name, start)` or `ctx.background.schedule(name, cron, work)`
during setup. Each attempt or scheduled invocation gets its own `run.signal`,
`run.effect` and abortable `run.sleep(ms)`. See [background work](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/backend-context.md#background-work).

From SDK 0.6.275, inject `threads` on the server to call
`ctx.threads.retry(threadId, options?)` and `ctx.threads.queue.list(filters?)`.
Pass a queued row straight to `queue.send(row, mode?)` or `queue.cancel(row)`.
See [threads and queued messages](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/backend-context.md#threads-and-queued-messages).
Provider Retry uses these operations without injecting `legacy`.

SDK 0.6.324+: use `await ctx.threads.get(id)` for current state,
`await ctx.threads.send(id, "Continue")` for commands and
`ctx.threads.events.follow(id, { afterSeq, signal })` for ordered events.
`spawn` and `fork` return an ID and the initial snapshot.
See [thread methods](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/backend-context.md#thread-methods).

SDK 0.6.324+: inject hosts. Use ctx.hosts.list(), ctx.hosts.get(id) and ctx.on('host/changed', listener) for machine changes and reconnects. Return the disposer from a scoped effect.
In an app, useObserve(ctx.hosts.observe(id)) reads a host from the live host list. Only ready snapshots have non-null data.

SDK 0.6.324+: inject environments. Use ctx.environments.list({ limit: 20 }) and ctx.environments.repos(id). Creation requires hold: "plugin" or "user"; the caller provides no plugin ID.
In an app, useObserve(ctx.environments.observe(id)) reads the existing live detail cache. Ready data is the environment record, not the legacy hook's display labels.

SDK 0.6.324+: inject projects. Use ctx.projects.list({ includePersonal: true }) and ctx.projects.get(id) for one project. Branches require a hostId; choose at most one hostId or environmentId for routed file reads.
In an app, useObserve(ctx.projects.observe(id)) reads project data from the project list, including the personal project.

SDK 0.6.323+: Grant agent/configure and agent/instructions individually in inject. Use ctx.on('agent/configure', session => ({ skills: [...] })) for per-session selection and ctx.on('agent/instructions', ({ projectId }) => text) for dynamic instructions. One synchronous listener per owner and event. Return null for no dynamic text.

SDK 0.6.330+: Grant agent/workspaceSources in inject. Use ctx.on('agent/workspaceSources', async workspace => ({ skillRoots: workspace.additionalWorkspaceFolders.map(folderPath => ({ folderPath, relativePath: '.agents/skills' })) })) for read-only project skills. Return instructions alongside skillRoots for a session, or null to opt out. Catalog queries have session set to null. bb awaits each plugin for up to 10 seconds and reports failures.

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

SDK 0.6.313+: definePlugin from @get-bb/plugin-sdk/next selects a server by default, runtime: "app" for a UI entry or runtime: "host" for a worker. Use inject: ["threads"] to get ctx.threads. A runtime: "shared" plugin mounted with ctx.use(reader, config) only receives its declared commands and events.

Use ctx.on or ctx.once with thread/changed, project/changed, environment/changed, host/changed, system/changed or system/configChanged and the corresponding injection. connection/changed needs no product. Declare service events with defineService(key, methods, { events }). The publisher declares provides: { tasks }, calls ctx.provide("tasks", methods) and awaits ctx.emit("tasks/changed", payload). A required server reader or the owning app uses inject: { tasks } and ctx.on("tasks/changed", handler).

SDK 0.6.328+: For a plugin and its own app, defineService(":layout", methods) takes the installed plugin ID. Declare provides: { layout } and ctx.provide("layout", implementation) on the server; inject: [layout] in the app. Use an explicit owner for other consumers. A state member can declare legacyTag to keep one old whole-snapshot refresh name; new members need no tag. SDK 0.6.329+: For V1 readers grouped by a required string ID, declare legacyGroup: { name: "runs", by: "threadId" } on each matching state member. Calling refresh("active", { threadId }) preserves the runs:ID group across those views. Pass the canonical ID. Omit migration aliases for new services.

SDK 0.6.313+: Declare state({ input, output }) next to remote methods. Implement a null-input member with observable(initial), or supply { read, watch } for externally owned data. The app calls useObserve(ctx.tasks.member(input)); no request starts during render. Use defineService<Model>(key) for app-local models.

SDK 0.6.324 provides app snapshots for the same `threads` token.
Call `useObserve(ctx.threads.observe(id))` in a mounted component
or subscribe to the store outside React. See [observable thread methods](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/client-context.md#observable-thread-methods-sdk-06324).

`bb plugin new hello` still creates a stable plugin. To try the preview,
add `--next` or migrate one entry at a time. The SDK belongs in `dependencies` for bundled `/next` helpers. Check
declared floors with `bb plugin doctor` and inspect required services after
install with `bb plugin graph` or `(await bb.sdk.plugins.list()).plugins`
(optional `context` field since SDK 0.6.267). See the
[migration checklist](https://github.com/get-bb/bb/blob/main/plugins/bb-guide/skills/bb-plugin-authoring/references/distribution.md#migrating-one-entry-to-next).

From the bb repository, run `pnpm plugin-sdk:migration-report` or
`pnpm --silent plugin-sdk:migration-report --json` for first-party entries
and the Plugin Guide catalog. Add `--legacy` to list Context entries that
declare the legacy token (including aliases) or need review. It checks
entry declarations, not property access. Dynamic injections and wrappers
may need review; inspect re-exports manually. `bb plugin graph --legacy` lists
live server Context entries declaring `@bb/legacy`. Older
artifacts may have implicit access without declaring it. The report
doesn't measure how much core functionality is implemented by services.
For the SDK surface itself, build the portable declarations and run
`pnpm plugin-sdk:parity --prefix bb.sdk.threads`. The [parity inventory](https://github.com/get-bb/bb/blob/main/docs/plugin-sdk-parity.md)
distinguishes Next availability, implementation, test links and first-party
references. Its decision check runs in the SDK test suite.

Provider Retry owns the decision contract. Automations keeps a checked copy
until that contract can be installed independently by both plugin forks.

## Composer customization

Composer UI extensions register through `app.composer.customize(...)`. A
`ComposerCustomization` can contribute React action and banner components,
host-rendered `ComposerPlusMenuItem` and `ComposerSendMenuItem` rows, and
`ComposerRichTextSpec` rules. Mounted components use `useComposer()`: one
stable handle for the composer's text, mentions, picker selection, scope,
layout, run and submit state, writes, effects, and input locking. Selection is
reactive and is `null` for composers without pickers. Panels and pages that
write into a composer the user picks use `useComposers()`, one handle per
composer on screen.
Any mounted plugin component can call `experimental_useAppPanel()` for the
side panel of the surface it renders in (a thread view, a plugin page, or the
New thread screen). `openTab({ tab, target?, params?, title? })` selects one of
the plugin's registered `experimental_tab` tabs; on the New thread screen a
thread-context action tab resolves against `experimental_newThreadPanelAction`
with the same id. `toggleTab(options)` closes the panel when that tab is
showing and otherwise opens it, and `close()` closes the panel. Commands,
thread actions, message actions and panel actions receive the same controller
as `panel`.

Use `UrlLink` for a real anchor that applies BB's current
in-app/external-browser preference on ordinary HTTP(S) activation, or
`useBbNavigate().openUrl(url)` for a button or menu. Internal app
routes, modifier clicks, explicit anchor targets, and unsupported schemes stay
browser-owned. A `_blank` or named target preserves supplied `rel` tokens but
adds `noopener noreferrer` unless `rel` explicitly contains `opener`, so a
newly opened page cannot control BB by accident. The frontend harness records
both forms in `navigateCalls` and accepts an `openUrl` behavior option.

Use `experimental_FileLink` for an explicit live folder, host, or
thread-storage file. Ordinary activation opens the shared BB preview and its
context menu exposes built-in/plugin viewers, preferred external opening, and
copy actions. Valid targets expose an encoded, scheme-safe anchor href so
modifier clicks, downloads, and copied links cannot reinterpret a file name as
an external URL scheme. Malformed runtime targets—including traversal paths
and ill-formed Unicode—have no active href and cannot record a preview in the
frontend harness. Buttons and menus can call
`experimental_openFilePreview({ target, location })` or
`experimental_openFileExternally({ target, location })`; both return whether
the current host accepted the intent. Pass `opener: "<id>"` to
`experimental_openFilePreview` to show the file with one of your own
`fileOpener` registrations for that open, as the "Open with" menu does. The
`experimental_useCanOpenFileExternally(target)` hook reports whether the
external open can succeed now (false while loading) and re-renders the
component when that changes; use it to disable an Open externally control.
Targets never infer an ambient environment.
The frontend harness records both methods and accepts `openFilePreview`,
`openFileExternally`, and `canOpenFileExternally` behavior options.

To show a terminal beside your UI, create it with `useSdk().terminals.create`
in the thread, environment, or host directory you want, then call
`useBbNavigate().experimental_openTerminal({ terminalId })`. It resolves
whether the current surface selected the terminal's tab; thread surfaces accept
only their own thread's terminals. The harness records the call and accepts an
`openTerminal` behavior option.

Give a fixed tab (thread or nav-panel) an `experimental_target.validate` type
guard, call `experimental_useAppPanel().openTab({ tab, target })`, and read the
in-memory state inside the tab with `experimental_useFixedTabTarget(tab)`. The target survives tab, panel, and
route remounts for the current app session; call `clear()` when the tab returns
to its untargeted state. The host validates JSON before the owner's type guard,
persists only selection, and returns false for an unavailable tab or invalid
target. The frontend harness records every controller call in
`experimental_panelCalls`, accepts an `experimental_panel` behavior, and can
seed `experimental_fixedTabTarget` state.

Every controller call reports the same way: `true` when the host accepted it,
`false` when it declined (non-JSON `target` or `params`, a tab the plugin did
not register for the surface, or a surface with no side panel). A decline is a return value, never
a thrown error, so a plugin registering several kinds of action can share one
open routine and branch on the result.

Use `app.slots.experimental_appOverlay({ id, component })` for additive,
app-wide floating React UI. BB mounts the component once per app window through
the normal plugin slot boundary, so SDK hooks and plugin CSS work and React
context survives portals. This app-level boundary includes the sidebar thread
data and action hooks. Hooks whose contract requires a particular surface,
including `useComposer`, remain limited to that surface.
The plugin owns the overlay's chrome, positioning, visibility, focus, and
responsive behavior; a crashing overlay is hidden without affecting siblings.
Use a content script for app-wide DOM behavior that does not need React context.

See the
[`composer-customization` reference plugin](../../examples/plugins/composer-customization/README.md)
for every region in one small app. The deprecated pre-1.0
`app.slots.composerAccessory(...)` footer API has been removed; migrate footer
controls to actions or the plus menu and larger content to banners.

## Trusted frontend content scripts

Use `app.contentScripts.register({ id, mount })` for ordinary
bundled TypeScript/JavaScript that enhances the bb app shell without rendering
a React slot. The host supplies `{ pluginId, generation, signal }`, awaits
mount setup, and owns abort plus exact-once reverse-order disposal across hash
reload, disable, removal, failed replacement, and app-window teardown. The old
generation is disposed before candidate mounts, so generations never overlap.
When the page unloads, the host aborts and cleans up content scripts but leaves
slot components mounted for the browser to discard, so React effect cleanups do
not run at unload. Save state as it changes, or flush it from a content script
cleanup. Content scripts are trusted same-origin page code, not a sandbox.

Static styles should stay in the normal imported `app.css`. The host keeps
that stylesheet active while the plugin has rendered slot, panel-header, or
portal UI, and for the full lifetime of any active content-script generation;
it is not an app-wide stylesheet hook. Use manifest `bb.themes` entries for
app-wide selectable palette CSS. Styling or decorating existing app-shell DOM
belongs in a content script, and scripts may own dynamic DOM/style nodes only
when their disposer removes them. See the
[`content-script` reference plugin](../../examples/plugins/content-script/README.md)
for a cleanup-safe editor enhancement.

## External plugin tests

The packed package includes executable JavaScript and portable declarations
for `@get-bb/plugin-sdk/testing` and `@get-bb/plugin-sdk/testing/app`; neither subpath
imports BB workspace packages or source TypeScript at runtime. Install the SDK
with the test stack used by your plugin (the peer dependencies are optional so
headless plugins do not install a browser harness):

```sh
npm install --save-dev @get-bb/plugin-sdk vitest better-sqlite3 cron-parser hono
npm install --save-dev react react-dom @testing-library/react jsdom # frontend tests
```

Backend example:

```ts
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";

const host = createFakePluginHost({ pluginId: "notes" });
await plugin(host.bb);

await host.harness.behavior.resolveAgentConfiguration(
  makePluginAgentConfigurationContext({
    provider: { id: "codex" },
  }),
);
await host.harness.behavior.callRpc("list", { query: "today" });
expect(host.harness.inspection.registrations.rpcMethods).toContain("list");
await host.harness.lifecycle.dispose();
```

`makePluginAgentConfigurationContext`, `makeMessageDispatchHookContext`,
`makeHostResponse`, `makeThreadResponse`, `makeQueueEntry`, and
`makeTurnFailedEvent` return
complete deterministic SDK objects. Pass partial overrides so a behavioral
test shows only the values relevant to its scenario. Nested context
members merge partial overrides against complete defaults, so required contract
additions remain localized to the shared fixtures.

`harness.behavior` contains deterministic host inputs (RPC/HTTP/CLI calls,
events, settings, tools, interactions, and schedules), `harness.inspection`
contains registrations and recorded state, and `harness.lifecycle` owns atomic
reload and disposal. Every pre-existing direct member remains as an alias for
source compatibility. A successful `reload(factory)` preserves settings, KV,
and database state and invalidates the old API only after the replacement
factory succeeds; a failed factory leaves the old load live.

Frontend example (`// @vitest-environment jsdom`):

```tsx
import {
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";

const app = await loadPluginApp(() => import("./app.js"));
const scripts = await mountPluginContentScripts(app, { pluginId: "notes" });
const slot = renderSlot(
  app.homepageSections[0]!,
  { projectId: "proj_1" },
  {
    rpc: { list: () => [] },
    context: { projectId: "proj_1", threadId: null },
  },
);

await slot.behavior.emitRealtime("notes-changed", null);
expect(slot.inspection.rpcCalls).toHaveLength(1);
slot.lifecycle.unmount();
await scripts.lifecycle.dispose();
```

`loadPluginApp` installs the runtime and validates all registrations; pass the
imported module or a thunk, and `{ hasServers: true }` to define the app as bb
Desktop or the mobile app would (`experimental_hasServers()` is false
otherwise). `@get-bb/plugin-sdk/app` exports look the runtime
up when they are called or rendered, so a static import of `app.tsx` or of
components works too. `mountPluginContentScripts` mirrors the host's ordered mount,
rollback, independent per-window signal, and exact-once disposal. `renderSlot` supplies
RPC, realtime, settings, navigation, context, and scoped composer behavior,
then returns Testing Library queries plus the same behavior/inspection/lifecycle
split; it installs the runtime too. Call `installTestPluginRuntime()` yourself
only when a test renders plugin components without `renderSlot`.

## Fidelity boundaries

The backend fake matches observable schema-RPC validation/errors and strict
JSON results, additive events, keyed-registration failures, atomic reload,
settings, KV/database storage, conditional agent configuration, request input,
and disposal order. HTTP runs through Hono but does not enforce BB's local or
token authentication. Background services and schedules run only when driven;
there are no restart timers or cron sweeps. Storage is process-local in a
temporary directory, secrets are kept in memory, `bb.sdk` is always bound and
unstubbed calls throw, and cross-plugin/global collision policy is outside one
fake host.

The frontend harness matches registration validation, content-script mount and
cleanup ordering, RPC/realtime JSON
boundaries, panel and slot props, navigation recording, and composer text,
scope, quote, mention, focus, and clear behavior. It does not reproduce BB
layout, CSS, persistence, routing, host authentication, crash boundaries, or
multi-plugin arbitration; use a live BB test for those boundaries.

## Declaration surface

The complete root declaration flattens the unpublished BB workspace contracts.
The testing declarations reuse that public `@get-bb/plugin-sdk` root instead of
embedding a second copy, and no declaration depends on unpublished `@bb/*`
packages. Genuine npm types (`hono`, `better-sqlite3`, React, and Testing
Library) remain peer imports. Zod is a runtime dependency of the SDK, so
plugins only declare it when their own source imports it. Scaffolded plugins depend on this package —
`bb plugin new` pins it exactly in `devDependencies` — and read the root/app
declarations straight from `node_modules/@get-bb/plugin-sdk/bundled-types/`,
the same files the testing subpaths reuse. Plugins scaffolded before that
switch still vendor a copy of the root/app declarations in `types/` and map
`@get-bb/plugin-sdk` onto them through their `tsconfig.json`; `bb plugin
types` keeps those refreshed until they migrate.
