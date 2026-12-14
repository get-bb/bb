# Plugin SDK parity inventory

The current authoring model is [Context plugins](plugin-sdk-framework/authoring.md).
Use this report when changing the existing SDK or planning a Context service.
A decision for every API is the goal. A duplicate of every method on `/next`
is not. This is repository tooling, not a change to the default plugin starter.

## Run it

From the repository root, rebuild declarations after changing the SDK or
switching branches. The report reads the **built** portable declarations,
not the working tree's source files.

```sh
pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk
pnpm plugin-sdk:parity
pnpm plugin-sdk:parity --prefix bb.sdk.threads
pnpm --silent plugin-sdk:parity --json > parity.json
pnpm plugin-sdk:parity --check
```

`--prefix` matches names, for example `app.slots`, `host`, or
`./app#BbNavigate`. It only filters the display. `--check` skips plugin
analysis (`adoptionScanned: false`); it does not mean zero references.
For entry style and explicit legacy injection, use
`pnpm plugin-sdk:migration-report --legacy` instead.

## Read the results

The runtime summary counts distinct callable and leaf property paths rooted
at `BbPluginApi` (`bb`), `PluginAppBuilder` (`app`) and
`ExperimentalHostRpcContext` (`host`). Nested SDK objects such as
`bb.sdk.threads.queue` are traversed, not counted as one capability.
The experimental count means a path contains an `experimental_` segment.

JSON includes two other **overlapping** views: public type and value exports
by subpath, and direct callable members of exported contracts, including
handles such as `PluginSettingsHandle.get`. Don't sum the views. `preview`
indexes Next separately, including Context paths with canonical injection
aliases (`ctx`, `appCtx`, `worker`, `call`) and without the legacy bridge.
New Next-only methods do not inflate migration coverage.

For each source key:

- **Availability**: only `available` means usable without injecting legacy.
  `partial` covers a subset. `in-review`, `planned` and `unmapped` get no
  credit, even if a proposed target now exists (`targetDeclared`).
  `unchanged` covers retained imports; `not-applicable` records exclusions.
- **Implementation**: `adapter` forwards through the existing API; `shared`
  identifies a common implementation or registrar used by both paths.
  For example, a typed slot can be available but still call the legacy
  collector. `unknown` means not assessed, not a failed test.
- **Compatibility**: `test-linked` points to relevant test files for review.
  File existence is checked, not the adequacy of individual assertions.
  The gate cannot prove behavior, matching signatures or implementation sharing.
- **References**: `consumers` and `targetConsumers` list plugin directories
  with static references to the respective declarations. For shared method
  declarations, the scanner checks the receiver; uncertain references go in
  `ambiguousConsumers`. The summary counts paths with references, not plugins.
  A target like `ctx.provide` has multiple uses; a reference does not prove
  that a particular source call migrated.

The scanner follows manifest server, app and host entries and their relative
imports, not arbitrary dependencies. Imports and type references can count;
dynamic access, wrappers and code with incomplete types can be missed.
Internal-only names/subpaths, payload fields, individual overloads, library
methods, and arbitrary methods returned by functions are not separate keys.
Keep the stable API audit, source/export checks and behavioral tests.

## Update a decision

The [decision file](../packages/plugin-sdk/scripts/parity-decisions.json)
contains exact keys, grouped by area. The SDK test suite builds declarations
and runs [the check](../packages/plugin-sdk/scripts/api-parity.test.mjs).
A new nested method, handle method, or public export has no implicit default.

1. Run the check and inspect unclassified or stale keys. Add or move each exact
   key in the decision file. Don't regenerate an acceptance snapshot.
2. Choose `expose`, `redesign`, `consolidate`, `retain`, `deprecate`, or
   `omit`. Use `review` with `unmapped` for an explicit unresolved decision.
   Explain deprecations and omissions. A declaration view can still need
   review when a related runtime path has already migrated.
3. For `available` or `partial`, use pairs such as
   `["method bb.storage.experimental_directory", "ctx.storage.directory"]`,
   specify the implementation and link SDK-relative compatibility tests.
   For `in-review`, include a proposed target and review note. Revisit the
   decision on landing. Update the Context probe for new injection families.
4. Run `pnpm exec turbo run test --filter=@get-bb/plugin-sdk`. Duplicate and
   stale keys, missing targets for credited mappings, invalid evidence paths
   and unclassified APIs fail the test.

## Workspace and interactions

At SDK 0.6.293 the inventory accounts for all 391 runtime paths: 194 available,
4 partial, 42 planned, 149 unmapped and 2 not applicable. The ten new mappings
below are seven shared calls and three adapters. They do not change the denominator.

| Existing paths                                                         | Next destination                                                       | Implementation                                                                                                |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `threads.open`, `paneAction`, `tabs.get`, `tabs.update`                | `ctx.workspace.thread(id)` → `open`, `pane`, `tabs.get`, `tabs.update` | Shared caller SDK. The server sends presentation commands; it does not inspect a particular browser's layout. |
| `threads.sidebarPage`, `projects.sidebarBootstrap`, `hosts.pickFolder` | `ctx.sidebar.page`, `ctx.sidebar.bootstrap`, `ctx.dialogs.pickFolder`  | Shared caller SDK. Server picker requests need both host IDs.                                                 |
| `bb.ui.requestInput`, `registerMentionProvider`                        | `ctx.interactions.request`, `ctx.mentions.register`                    | Adapters to the existing UI registrar. Ask User Question and Plugin Guide exercise them.                      |
| `app.slots.pendingInteraction`                                         | `ctx.slots.register(question, { component: Card })`                    | Adapter to the native renderer. Ask User Question shares one contract across the two entries.                 |

Inject `workspace` and `slots` from `/next`. UI-specific tokens and
`defineInteraction` live in the React-free `/next/app` entry, including
those used on the server. The app observes local state, not a server mirror:

```ts
const layout = useObserve(ctx.workspace.observe());
const thread = ctx.workspace.thread(threadId);
const tabs = useObserve(thread.tabs.observe());
const navigation = useObserve(ctx.sidebar.observe());
```

`thread.focus()` uses split placement: focus an existing pane or open
the thread. The server's split option takes a direction, not a boolean.
The app supplies the picker client identity from the local daemon.
The tab observer shares the core revision check and detail subscription.
See `apps/app/src/lib/app-resources.test.ts` for stale fetches and teardown.

The entry scan finds 12/54 server, 7/49 app and 1/15 host entries using
Context. GitHub opens linked threads with a local workspace handle. GitHub,
Skills and Automations navigate panels. Skills and Automations open drafts
without sending them. Automations still needs legacy for composer customization.
There are no bundled callers yet for the seven server workspace and sidebar
methods, local tab or sidebar observations, or active composer insertion.
The hook mappings are **partial**: file and terminal navigation and richer
composer editing still require the existing API. Slot registration references
alone do not identify the target; inspect the actual renderer registration.

## Agents and providers

All 15 server paths in this group are available without `legacy`. They map
to 14 distinct Next methods: `bb.sdk.system.executionOptions` and
`bb.sdk.providers.models` already shared the same underlying request.
The report also maps eight duplicate authoring members and three public
views of the app directory hook. These **do not** add runtime paths.

| Source                               | Next                                                                               | Implementation and adoption                                                                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bb.agents` (5)                      | `ctx.agents.configure`, `instructions`, `tool`, `toolSource`, `mcpServers`         | Adapters on the owner registrar. BB Guide configures sessions, Ask User Question registers a validated tool, MCP Gateway supplies dynamic tools and servers. |
| `bb.providers` (3)                   | `ctx.providers.register`, `byId(id).contributeEnv`, `byId(id).contributeEnvHealth` | Adapters on the existing provider registrar. Pi declares a provider, Account Pool supplies environment and health.                                           |
| `bb.sdk.providers` (4)               | `ctx.providers.catalog`, `list`, `models`, `byId(id).setEnabled`                   | Shared caller SDK. Provider Usage reads the catalog, Automations and Workflows read availability, Workflows reads models.                                    |
| `bb.sdk.system` (3)                  | `ctx.providers.models`, `states`, `usage`                                          | Shared caller SDK. Health and usage also have ID-bound reads.                                                                                                |
| `experimental_useProviders` (1 hook) | `appCtx.providers.observe()`                                                       | Shared directory query and selector. Skills reads the roster with `useObserve`.                                                                              |

The catalog includes disabled entries; `list` is routed availability.
Use `byId(id).models(route)` for one provider. The app has read-only
`models(route).observe()`, `state(route).observe()` and
`usage({ hostId }).observe()` on that handle. Usage observes a cached
read, not a metering stream. Server controls have no app counterpart.

A mapped path is not proof of migration. At M6.8, eight first-party
plugins reference 11 of the 14 server targets. The inventory finds no
first-party Next calls to `setEnabled`, `states` or `usage` yet. Account Pool needs
the stable state reader during disable inspection **after** its Context
has been cancelled. MCP Gateway and Workflows still register other tools
through the stable API. Provider icons and interaction cards belong to
the UI work, not this group. Thread execution stays on `ctx.threads`.

Server compatibility tests compare all three model request paths in
`apps/server/test/services/plugins/plugin-sdk.test.ts`. The built Pi
entry is checked alongside three stable provider factories in
`packages/plugin-build/src/builtin-server-artifacts.test.ts`.
`apps/app/src/lib/app-resources.test.ts` exercises route separation,
subscription sharing, missing health records and cancellation. The
entry report recognizes a local factory that directly returns the
definition; more complex wrappers still need manual review.

## Hosts, environments and projects

Of 66 existing SDK methods, 64 are available without `legacy` on the server.
All 64 use the same caller-scoped SDK as the existing API. A synchronous
`byId(id)` binds that ID without reading the resource. Related IDs remain
explicit. Machine management (`ctx.hosts`) is separate from invoking a
plugin on a daemon (`ctx.remote.host`).

| Resource                                               | Available | Coverage                                                                                            |
| ------------------------------------------------------ | --------: | --------------------------------------------------------------------------------------------------- |
| [Hosts](https://github.com/get-bb/bb/pull/9549)        |   24 / 26 | Listing, creation, providers, machine lifecycle, repositories, paths and provider CLI jobs          |
| [Environments](https://github.com/get-bb/bb/pull/9550) |   11 / 11 | Discovery, explicit holds, pagination, lifecycle, repositories, paths and commits                   |
| [Projects](https://github.com/get-bb/bb/pull/9552)     |   29 / 29 | Execution, branches, files, prompt history, attachments, sources, folders and machine configuration |

The workspace group covers `hosts.pickFolder` and `projects.sidebarBootstrap`. The existing SDK already deprecates
`hosts.createJoinCode`; use machine creation and `enrollmentCommand()` instead.
The one-off migration cleanup `hosts.experimental_deleteOldServerCopy` is
intentionally omitted. All four remain on the existing SDK.

App handles expose only `byId(id).observe()`. They read the shared host
list, environment detail or project list. They do not replace richer UI
hooks. The host change and reconnect listener is not a general replacement
for `bb.sdk.subscribe`.

Use `--json` to inspect actual references:

- Keep Awake reads `ctx.hosts.list` and listens through `ctx.on("host/changed", ...)`.
  All three entries now run without `legacy`.
- Git reads `appCtx.environments.byId().observe`. The scanner distinguishes
  instantiated receiver types for the shared `AppResource<T>` declaration;
  Git is not credited with observing hosts or projects.
- Automations reads `ctx.projects.list` and `ctx.projects.byId().get`.
  Git and Automations still need legacy for other operations.

The SDK's `next-resources.test.ts` exercises dispatch across the three
families, including owner attribution, nested IDs and cancellation.
`apps/server/test/services/plugins/plugin-sdk.test.ts` compares representative
requests. `apps/app/src/lib/app-resources.test.ts` verifies cache changes,
shared subscriptions and teardown.

## Thread handles

Use `--prefix bb.sdk.threads` to review all 77 methods (15 experimental).
The server and app probes derive their own injection tokens. For these
services the scanner also visits the actual return type of `byId`. It doesn't
infer a usable path from an exported interface alone. The parentheses in
`ctx.threads.byId().send` stand for a call with the thread ID.

| Review                                          | Source paths                     | Destination                                                    |
| ----------------------------------------------- | -------------------------------- | -------------------------------------------------------------- |
| [#9516](https://github.com/get-bb/bb/pull/9516) | 4 retry and queue operations     | `ctx.threads.retry` and workspace `ctx.threads.queue`          |
| [#9527](https://github.com/get-bb/bb/pull/9527) | 68 additional thread operations  | Collections and `ctx.threads.byId(id)`                         |
| Workspace and sidebar                           | 5 presentation operations        | `ctx.workspace.thread(id)` and `ctx.sidebar.page`              |
| [#9534](https://github.com/get-bb/bb/pull/9534) | App hook, separate from those 77 | `appCtx.threads.byId(id).observe()` with `useObserve` in React |

`archiveAll` and `archive` share a target: both archive one thread with
cascade semantics. The two queue list contracts do **not** share a target.
Use the workspace list for filters across threads, or the bound queue for
one thread. Ordered `events.follow` is new; it does not replace a snapshot.

Each source has one canonical destination. For alternate spellings, inspect
`preview` in JSON. For example, Provider Retry can use the handle's
`ctx.threads.byId().retry` rather than the collection's `ctx.threads.retry`.
Use `--prefix ctx.threads` or `--prefix appCtx.threads` with `--json` to see
those references.

All 77 thread methods and the separate app snapshot mappings are now
available without legacy. The SDK tests linked by the inventory cover
contract families, not every individual option. The server's
`apps/server/test/services/plugins/plugin-sdk.test.ts` compares requests
and caller identity. The app's `apps/app/src/lib/thread-state.test.tsx`
checks cache handoff, watch sharing and cancellation.

## File and repository ownership

The scanner follows the HostFiles declaration through `ctx.files.onHost()`.
The optional-routing entry `defaultHost()` returns the same handle, so its
uses count against that canonical method family, not a second set of
methods. A reference alone does not establish how a caller selected a host.

Resolve repository membership explicitly with
`ctx.environments.byId(id).repos()`, or discover repositories using
`ctx.hosts.byId(id).discoverRepos()`. Project branches are on
`ctx.projects.byId(id).branches()`. Use the host file service to read
disk or a named revision. File opener selection is a typed slot, not a
second filesystem API. The navigation service handles preview, opening
an external editor, and revealing an existing terminal.

## Execution ownership

Use `terminals.create({ scope, cols, rows, start })` for an interactive
session or a visible command. Choose exactly one thread, environment or
host directory. A thread creation can also name a linked environment.
Use `start: { mode: "argv", argv }` for exact arguments, rather than
constructing a shell command. The session outlives the requesting plugin.
Restart returns the metadata of a replacement shell. The existing handle
still addresses the original session. Rebind with
`const next = ctx.terminals.byId((await session.restart()).id)` before
issuing commands or closing the replacement.
Read output explicitly using the returned cursor and check for truncation.

Keep a plugin-specific daemon operation on `ctx.remote.host(contract)`:
the Git plugin owns Git status, diff and branch behavior. For durable
agent work use `ctx.threads`; for owned recurring jobs use
`ctx.background`. The audited surface has no additional general process
primitive to migrate. This milestone does not add a parallel shell API.

App terminal observers consume metadata updates from the core cache and
use a foreground refresh while subscribed for changes outside this app.
They do not attach a terminal socket, collect output or send input.

## System configuration and administration

SDK 0.6.304 accounts for all 36 `bb.sdk.system` methods. Of those,
35 use the shared caller SDK, including the three provider reads already
mapped above. The remaining telemetry method records bb product events;
it is intentionally absent from Next rather than a general plugin event API.
Stable clients are unchanged.

| Import         | Server token         | Operations                                                              |
| -------------- | -------------------- | ----------------------------------------------------------------------- |
| `/next`        | `system`             | Config, version and attention (3)                                       |
| `/next`        | `preferences`        | Saved UI list, revision-guarded set and unconditional reset (3)         |
| `/next/system` | `systemSettings`     | General settings, keyboard replacement, experiment patch and reload (4) |
| `/next/system` | `platform`           | Updates (6), CLI and skills (5), mobile metadata (2), quit status (1)   |
| `/next/system` | `aiServices`         | List, select, test and transcribe (4)                                   |
| `/next/system` | `machineEnvironment` | Redacted list, set, remove and full replacement (4)                     |

App entries can observe config, the host directory and saved UI preferences
through shared query caches. They do not receive these administration
commands. Injection declares dependencies, not a security sandbox. Server
validation remains authoritative; unloading stops future commands, not
side effects already dispatched.

Automations, Provider Usage and Docs read config to resolve placement or
host order. Skills observes config and hosts; Thread List reads saved UI
preferences during migration. The static scanner may not count calls
through helper parameters. These are scoped migrations, not claims that
their whole entries are legacy-free. Administrative commands have contract
tests, not production plugin adoption.

Across the SDK, 244 of 391 runtime paths are available, 4 partial, 1 planned
(`bb.sdk.subscribe`), 139 unmapped and 3 not applicable. The available
and partial paths include 200 shared implementations and 48 adapters.
Excluding temporary build directories, 15 of 54 server, 10 of 49 app and
1 of 15 host entries use Context.

## Realtime subscriptions and reactive services

At SDK 0.6.312 the seven events of `bb.sdk.subscribe` map to typed
`ctx.on` overloads. Product changes require the respective injection;
connection changes are a lifecycle event. Resource
listeners preserve ID filters. The host listener also delivers reconnects.
Concurrency Limit and Storage Retention use that combined listener, not a
second connection subscription. No first-party plugin currently needs the
standalone connection listener.

- **Live state:** the state source’s `watch` runs for the
  first observer of a validated input or an individual key. Release the
  producer on abort or return cleanup. Git and GitHub PR Status keep
  existing wire names and key tags. `publication.refresh(method, input)`
  refreshes matching inputs or intersecting keys; omit the input for
  method-wide refresh.
- **Transient events:** `ctx.emit` and the app’s `ctx.on`
  carry delivery and dismissal in Push Notifications. The existing
  broadcast is neither private nor replayable. Automations and Account
  Pool change messages request rereads; those are state refreshes, not
  additional event pilots.

All four previously partial RPC paths remain partial. Service publication
covers schemas, cancellation, caller, user, descriptions and discoverability,
not every legacy cache-tag option. Invalidation does not accept arbitrary
tags. Typed connect and discover do not expose a raw method/output parser
pair or an unfiltered schema catalog. Automations prefers its injected
decision service; its RPC fallback discovers the declared method and selects
only Provider Retry, even if another plugin publishes the same name.
Whole-plugin cache flush has no first-party consumer and is intentionally
omitted on Next. No stable API is removed.

Of 391 runtime paths, 247 are available without legacy, four partial, 136
unmapped and four not applicable. The 251 mapped paths comprise 201 shared
implementations and 50 adapters. Typed watch and publish adapt existing
registrars rather than inverting them. Context adoption is 18/54 server,
11/49 app and 1/15 host entries, including entries that still inject legacy.

## Unified plugin entries (SDK 0.6.313)

All 30 entries already on Next now use `definePlugin` (22 packages).
Twelve server and five app entries still explicitly request legacy; none
of the worker entries on Next do. The rewrite changes the programming
model, not the availability or implementation counts above.

Compared with [0.6.312](plugin-sdk-framework/result.md), the count of
exported preview values falls from 55 to 53. The total preview rows
increase from 732 to 774. That count also includes types and members,
including local dispatch on each Context. Neither count measures how
many stable APIs have been replaced.

Scoped dispatch and shared plugin binding use the same implementation
on server and app. The worker uses the same private hook dispatcher.
Server service subscriptions depend on the active provider and consumer
generations. App subscriptions use the existing owner-scoped realtime
adapter. Only declared event payloads cross that boundary, not private
hooks, callbacks or return values. See the [shared reader](../tests/cordis-trial/native-retry.ts)
and [host tests](../apps/server/test/services/plugins/plugin-sdk.test.ts).

## Commands and thread actions (SDK 0.6.314)

Git and Push Notifications register their commands and thread actions
through slots. This removes two of the five remaining Next app legacy
grants. The 12 Next server grants are unchanged. Stable entries keep
their builder, including the old palette alias.

All three registration paths are partial adapters. They use the existing
collectors but do not pass the ambient browser SDK into callbacks.
Of 391 runtime paths, 247 are available, seven partial, 133 unmapped
and four not applicable. The 254 test-linked paths comprise 201 shared
implementations and 53 adapters.

## Message renderers (SDK 0.6.315)

Docs and Inline Vis register directives and fenced code renderers through
the same host as V1. Both paths are available through the typed slots
adapter. No renderer selection or fallback logic moved. Automations is
the only Next app entry still using the legacy builder.

Of 391 runtime paths, 249 are available, seven partial, 131 unmapped
and four not applicable. The 256 test-linked paths comprise 201 shared
implementations and 55 adapters.

## Composer contributions (SDK 0.6.316)

Automations no longer requests legacy. Prompt Library also opts into
Next for its menu, popup and keyboard command. All 12 of 49 app entries
now on Next use explicit grants without legacy. Of 31 Next entries
across app, server and host, the 12 remaining legacy grants are all on
the server. These counts describe registration, not every hook called
inside a component.

Customization and command registration are partial adapters. Both use
the handling editor, not a global composer or a V1 action context. Of
391 runtime paths, 249 are available, nine partial, 129 unmapped and
four not applicable. The 258 test-linked paths comprise 201 shared
implementations and 57 adapters.

## Sidebar footer (SDK 0.6.317)

Provider Usage and Server Switcher opt into Next for their disclosures.
Provider Usage publishes its existing getUsage method as a service, so
11 Next server entries request legacy instead of 12. No Next app or
worker entries request it. Adoption is 18/54 server, 14/49 app, 1/15 host.

Both footer registrations map to one target. Controllers use the same
host runtime. Action input is deliberately narrower, so both paths count
as partial. Of 391 runtime paths, 249 are available, 11 partial,
127 unmapped and four not applicable. The 260 test-linked paths comprise
201 shared implementations and 59 adapters.

## Server identity and install (SDK 0.6.318)

Workflows, Account Pool and Thread List use the installed ID as read-only
metadata, not a service dependency. All three still declare legacy for
other APIs. Install subscriptions adapt the existing host registrar.
Bundled plugins do not receive these events, so server tests exercise a
user-installed entry.

`bb.status.needsConfiguration` stays on V1 and counts as unmapped. Before
adding a Next service, reconsider which cases settings validation or the
plugin's own setup UI can handle.

Of 391 runtime paths, 251 are available, 11 partial, 125 unmapped and four
not applicable. The 262 test-linked paths comprise 202 shared implementations
and 60 adapters. Adoption remains 18/54 server, 14/49 app and 1/15 host.

## Optional service scopes (SDK 0.6.319)

`ctx.inject` adds a server composition primitive, not a V1 replacement or a
discovery mechanism. It follows local providers only. The installed server
fixtures cover late arrival, withdrawal, failed replacement and cleanup;
strict consumer tests check the child's narrower grants.

## Scoped refresh (SDK 0.6.320)

`ObservedRead.refresh()` uses the subscribed wire identity, not a transformed
schema result. Current V1 hooks and Next observations understand the same
internal read identity. Existing aliases, including cross-method and
output-derived tags, are distinct: a scoped refresh does not broadcast to
all their users. Coverage: next-producers, next-stream, rpc-query-host.

## Reactive pilots and RPC review (M6.18.3)

- **Git**: files, diff, repos and otherRepoChanges join status as service
  state. One environment subscription feeds multiple reads. The existing
  snapshot probe suppresses unchanged files. Stable readers still depend on
  `gitFilesTag`. See [mixed snapshot test](../plugins/git/server.test.ts).
- **Docs**: listNotes, readDocument, preparePreview and openFile use state.
  Vault-backed observers share a watcher; tree, document and ancestor folder
  changes have distinct readers. The default list follows vault replacement.
  Keep the V1 contract's output-derived tags and the UI's explicit refetch
  for edit/conflict handling. See [vault tests](../plugins/docs/server.test.ts).
- **Workflows**: follow the local Provider Retry service without requiring it.
  Use typed discovery for RPC-only installations; select only provider-retry.
  No provider, no decision yet, a final decline and a failed read are distinct.
  A failed local request is not silently replayed. See [handoff tests](../plugins/workflows/src/retry-handoff.test.ts).

The server combines same-turn exact and legacy notifications for a committed
Context generation. V1 factories and protocol messages are unchanged.
The [installed fixture](../apps/server/test/services/plugins/plugin-sdk.test.ts)
checks that a viewer matching both gets one change, not two.

| V1 path                                   | Next choice                                       | Why still partial                                      |
| ----------------------------------------- | ------------------------------------------------- | ------------------------------------------------------ |
| `bb.rpc.register`                         | `ctx.provide`                                     | Output-based cache metadata stays on legacy contracts. |
| `bb.rpc.experimental_invalidate`          | Watch `refresh()` or `Published.refresh`          | No arbitrary cross-method tag fanout.                  |
| `bb.sdk.plugins.callRpc`                  | Typed `ctx.remote.connect` or a discovered client | No untyped method/parser pairs.                        |
| `bb.sdk.plugins.experimental_discoverRpc` | `ctx.discover` by declared method                 | No unrestricted schema catalog.                        |

These are intentional boundaries, not proposals for parity wrappers. No
credit for removing individual calls inside an entry that still uses legacy:
33/118 Next entries across 24 packages, 11 server entries using legacy.
The 391-path breakdown remains 251 available, 11 partial, 125 unmapped
and four not applicable; 202 shared, 60 adapters, 262 test-linked.

## Service discovery reduction (M6.18.4)

SDK 0.6.321 removes `defineRemote` and the server `remotes` option from
new preview source. Server injection stays local; app injection projects
the same contract. Explicit RPC to a known owner still uses a scoped
client. [Discovery](plugin-sdk-framework/authoring.md#finding-implementations-sdk-06321)
matches one published method across owners. It is not a lifecycle edge.

- Workflows uses one declaration for optional injection and the RPC-only
  path. Automations also verifies the exact retry owner. Provider Retry
  discovers availability by its existing wire name.
- Provider Usage calls the client that listed each resource. Installed
  tests cover all four V1 sources, partial implementations, retirement,
  incompatible schemas, caller identity and stale readings.
- Git and the app checkout display pass the contract and method directly
  to their existing keyed hook. No cache or transport changes.

This changes how calls are expressed, not which V1 paths are supported.
The four RPC decisions above remain partial. No new entry or legacy grant.

## Server lifecycle decisions (M6.19)

SDK 0.6.322: `ctx.on("message/beforeDispatch", handler)` and
`ctx.on("thread/beforePurge", handler)` use the same registration table as
`bb.experimental_hooks`. Each decision is granted by name. The separate
`ctx.threads.queue.recheck()` command schedules dispatch, not deletion.
The server uses the same serial dispatch primitive as private events but
still validates decisions, isolates plugins, enforces timeouts and owns
policy. See [authoring](plugin-sdk-framework/authoring.md#server-decisions-sdk-06322),
[behavioral comparisons](plugin-sdk-framework/regression.md) and the
[full dispatch inventory](plugin-sdk-framework/dispatch-inventory.md).

Drafts grants only the dispatch event. Concurrency Limit and Storage
Retention migrated their decisions but still use legacy elsewhere.
34/118 entries across 25 packages now use Next (19 server, 14 app, one
worker); 11 servers still request legacy. Of 391 runtime paths, 253 are
available, 11 partial, 123 unmapped and four not applicable. The 264
test-linked mappings comprise 204 shared and 60 adapters.
