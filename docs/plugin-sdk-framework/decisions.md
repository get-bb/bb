# Plugin SDK decisions

`@get-bb/plugin` is the plugin API. It replaces the `/next` preview, which
stays only so that plugins built with it keep running. Decisions 1 to 6 were
made for the preview. They still hold, except where 7 to 14 say otherwise.

Use these decisions when planning a migration, not just when reviewing its
code. A reference to a V1 method tells us **which behavior to preserve**,
not which name to add to Next. See [authoring](authoring.md) for examples
and [parity](../plugin-sdk-parity.md) for how to read the inventory.

If a proposal conflicts with a decision, flag the conflict and get agreement
before changing direction. Record what supersedes it, why, and the checks
for the new behavior in the same change. An old example or an unmapped row
is not a reversal.

## Redesign review (BB-204)

The [proposed service graph](design.md) and [roadmap](roadmap.md) are
design work, not a change to the current authoring API. The six decisions
below still govern work on the current SDK. Record which changes are
accepted and for which generation before implementing them. Link the
checks below as they land. Do not silently reinterpret installed entries.

| Current decision  | Proposed change for the new API                                                                                                                                                 | Evidence before adoption                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1 · Services      | Keep RPC private. Replace owner-derived routing, explicit remote clients and discovery with injected contracts, selected providers and registries.                              | R2–R3 and R6: version matching, caller identity, replacement, rollback and no duplicate writes.             |
| 2 · Grants        | Inject the whole public service for the runtime, including listeners. Reserve emit, hook dispatch and refresh for the provider. Keep existing narrower grants on old entries.   | R3–R4 and R8: reject untyped undeclared access and retired handles; show old listeners gain no new rights.  |
| 3 · Intent        | Declare hooks and slots on the owning contract. Keep `ctx.on` and provider-defined decision order. Derive state refresh paths from the member and optional ID, not event names. | R4 and R7: dispatch ordering, scoped cleanup, `list/proj_123` across filters, reconnect and outlet removal. |
| 4 · IDs           | Keep direct IDs; address a machine operation by host ID first.                                                                                                                  | R5: isolate calls and cancellation across two machines.                                                     |
| 5 · Configuration | Prefer required settings and live changes. No new `ctx.status`.                                                                                                                 | R4 and R8: invalid values, waiting and V1 setup behavior.                                                   |
| 6 · Compatibility | Keep the replay requirement. Evaluate a separate package and generation-aware adapters, not a version bump in place.                                                            | R8–R11: unmodified archives, installed upgrades, rollback and a separate release decision.                  |

Sections 7 to 19 are an implementation of that design in `@get-bb/plugin`.
They differ from the proposal in two places, which still need a decision:

| Topic         | Proposal                                        | Implemented                                                                                   |
| ------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Refresh       | A `member/id` path                              | `refresh("member", id)`, and `refreshTags` for every list with a changed item                 |
| Order of work | Pause conversions until the two proofs are done | Both proofs and all bundled entries are done; of the core domains, only AI services has moved |

## 1. Provide services, not an RPC API

Use one `defineService` contract. The owner uses `ctx.provide`; a known
consumer injects the service and calls it directly. For example, migrate
`bb.rpc.register` to service provision, **not** to `ctx.rpc.register`.
The app can call `ctx.tally.add(input)` without constructing an RPC client.

RPC is the transport. Explicitly declare which methods can cross a runtime
boundary and validate their inputs and outputs. Keep local methods private.
Use `ctx.remote.connect(service)` for an intentional remote call or
`ctx.discover(service)` for unknown owners. Neither needs a second service
definition. Never retry a failed local call over RPC: that could execute
one command twice.

**Checks:** [public API inventory tests][surface] and
[service projection tests][services] cover the authoring surface, wire
aliases, validation, caller identity and local versus remote calls.

## 2. Grant only what the entry declares

Keep product services out of the base Context. Inject capabilities
explicitly, including `legacy` during migration. Enforce grants at runtime
as well as in TypeScript. A listener for `thread/beforePurge` gets neither
thread commands nor the right to emit that event. A replaced plugin must
not retain authority through a saved callback.

**Checks:** [untyped entry tests][grants] and [decision listener tests][listeners]
exercise missing grants, owner retirement and failed activation.

## 3. Distinguish calls, state and events

Call a service for an operation addressed to one owner. Use observable
state for a value that must be correct after reconnect. Use `ctx.on` or
`ctx.once` for occurrences, decisions and contributions; the owner controls
delivery order and how answers count. Do not create a separate hooks
namespace or use broadcast as discovery, a state store or a command bus.

Keep the original scope. A settings change belongs to its definition, a
worker exit to its worker. Do not move those callbacks to a global event
that loses the filter or outlives the owner.

**Checks:** the [dispatch inventory](dispatch-inventory.md) lists the
scopes. [Resource change tests][changes] cover filtering and teardown;
[dispatch tests][serial] compare ordering and stopping rules with Cordis.

## 4. Pass resource IDs to operations

For threads, projects, environments, hosts, providers and terminals,
pass the ID first: `ctx.threads.send(id, input)` or
`useObserve(ctx.threads.observe(id))`. Do not reintroduce `byId()` handles
or keep two authoring styles. An ID is sufficient to address the resource;
it is not a snapshot. Keep collection operations distinct when they read
different data, such as workspace and per-thread queues.

**Checks:** [public API inventory tests][surface] reject `byId`; the
[resource replay and compiled consumers](regression.md) exercise both
the migrated calls and the old bundle bindings.

## 5. Keep configuration status on V1

Do not add a Next `status` service to mirror `bb.status.needsConfiguration`.
First evaluate settings validation and plugin-owned setup UI. Keep the V1
path available where needed. An unmapped status row is not a request to
expose another capability.

**Checks:** [identity and install tests][identity] verify the absence of
`ctx.status` in both types and runtime. The [inventory tests][surface]
also check the export and the V1 decision.

## 6. Prove compatibility, not just coverage

Next is opt-in per entry. Keep V1 and already compiled bundles working;
do not make authors recompile to prove compatibility. This does not require
keeping obsolete preview syntax in new source. A migrated entry must
preserve user-facing behavior except for explicitly approved changes.
A mapped API or a passing typecheck alone cannot show that.

**Checks:** follow the [regression procedure](regression.md). Compare the
same scenario before and after, assert the expected result independently,
and run the archived bundles without rebuilding them. Include evidence
and any remaining gaps in the PR. Check the [support matrix](compatibility.md)
before changing loader, artifact or release policy.

## 7. Ship the API as its own package

`@get-bb/plugin` is the new API, and it starts at 1.0. Until it is stable, new
plugins use V1: `bb plugin new` creates a V1 plugin, and
`bb plugin new --preview-api` creates one on `@get-bb/plugin`. The `/next` syntax
gets no new features, and bundled plugins are not converted to it. V1 and
preview entries run unchanged in `@get-bb/plugin-sdk` 0.x.

This replaces "make `/next` stable". A new package gives the new API a clean
version number without breaking the major check that every V1 plugin depends
on. The API still changes often, so a new plugin on it could break with the
next update. The [authoring reference][reference] documents it, and
`bb plugin migrate --api` lists what to change in a V1 plugin.

**Checks:** [every V1 capability has a service][v1]; the [released
contracts][contracts] of a major version must stay compatible with the current
ones. Parts in `@get-bb/plugin/bb-only` are exempt, because bb refuses them in a
plugin that was installed from elsewhere.

## 8. A contract is a value, and its ID says who owns it

`defineService(id, members)` describes methods, state, events, hooks and slots
once, for every runtime. The ID is a plugin ID or `plugin-id/suffix`. A plugin
injects the contract, so TypeScript knows the calls and the loader knows the
dependency. There is no `ctx.discover`: a plugin that works with unknown
owners takes a hook or a slot instead.

`formerly` lists the names that a converted plugin used before, so callers
built against those names still reach it.

**Checks:** [contract tests][contract].

## 9. Any plugin may provide a service; one provider is active

This replaces decision 1's "one owner". Resolution order: the person's choice
(`bb plugin use`), the plugin that the service is named after, bb core, the
plugin that was in use before, then the only plugin that offers it. The others
stand by, and their effects do not run.

When several plugins remain, bb waits and names them, and the person chooses.
Neither install order nor load order decides. bb stores the provider in use
apart from the person's choice, and settles services without one only after
every plugin has loaded.

For a service that belongs to bb, only a bundled plugin becomes active without
being asked. An installed plugin needs the person to choose it. A service that
bb core still implements accepts no outside provider at all, until its domain
moves into a plugin.

A UI service comes from the person's choice, then from the plugin that provides
the owner's server service, then from the owner, then from the only plugin that
offers it. So `bb plugin use tasks team-tasks` moves the UI too, and a plugin
that stands by on the server has no UI. A plugin that replaces only UI is chosen
in Settings → Appearance, stored with the other choices about the UI
(`pluginPart.byName`), because the server does not know what an app entry
provides. An entry that provides only services in use from others stands by. One
that provides more runs, and its copy of the replaced service stays unused.

bb takes the UI that uses a service off the screen before it stops the provider.

**Checks:** [plugin graph tests][plugins], [AI services provider tests][ai].

## 10. Core services are rows in one table

`packages/plugin/src/internal/core-services.ts` maps each core contract to
the implementation that V1 uses. The server and the test host share it. To move
a domain out of core: provide its contract from a bundled plugin, delete the
row, and add the ID to `moved`. Consumers do not change. Core itself then uses
the service through `ServiceGraph.follow` and a small port, as
`apps/server/src/services/ai/ai-services.ts` does.

**Checks:** the table is typed as exhaustive; [AI services provider tests][ai].

## 11. Setup belongs to the version that is live

A plugin's `apply` runs before its version replaces the old one. `ctx.effect`
starts only after that. An event emitted earlier is validated, held and sent
once the version is live. An event from a version that has stopped is dropped.
A stop cuts off the calls that are running. The cleanup of that version can still
call bb's own services until it is done, because it may have to close or save
something there. Another plugin may be gone by then, so calls to it fail.
A setting change applies the plugin again unless the setting is `live: true`.
A plugin saves only its own `live` settings (`ctx.saveSettings`), and `ctx.onSettingsChange` reports only those: saving any
other one would stop the version that is saving it.
A `required` setting without a value makes the plugin wait, which replaces
`bb.status.needsConfiguration` and keeps decision 5: there is no status
service.

**Checks:** [server entry tests][server].

## 12. Hooks keep the rules of dispatch

`threads/beforeDispatch` asks every listener in install order. A rejection
stops, waits are collected, a listener has 10 seconds, and a listener that
fails blocks the message. A plugin has one listener for it.

**Checks:** [plugin graph tests][plugins].

## 13. Host services take a host ID and never block activation

A host service runs on each machine, so its calls take `hostId` first. A
machine that is offline fails that call and does not make a plugin wait.

**Checks:** [plugin graph tests][plugins].

## 14. A service has its own version

`defineService(id, members, { version: "2.1" })` versions the contract, apart
from the package that exports it. A plugin bundles the contract it was built
with, so that copy says what the plugin needs. The provider's copy must have
the same first number and at least the same second one (for `0.x`, the same
second one). This holds for every provider, not only the plugin that the
service is named after. There is no range to declare, and `package.json` is
not read. The default is `"1.0"`.

This replaces the first version of this decision, which checked the
`package.json` range against the version of the package. That said nothing
about another plugin's implementation.

Core services follow the engine's version. UI services are checked the same way
in the app (decision 24). A machine service has a version too, but nothing waits
for it: bb sends every machine the worker that belongs to the running plugin.

**Checks:** [plugin graph tests][plugins]; [the version of a bundled service
rises when its shape changes][service-versions].

## 15. A keyed state is followed one key at a time

A state that takes `{ keys }` and returns a record has `keyTags`. bb caches,
watches and refreshes each key by itself, so a long sidebar reads again only
the row that changed. It stays one member with one batched read.

**Checks:** [server entry tests][server].

## 16. A stored setting that fails its schema becomes the default

A plugin gets only values that its schema accepts. For a list whose good
entries still count when one is wrong, `keepInvalid` gives the plugin the
stored value, so a later save cannot erase the list.

**Checks:** [server entry tests][server].

## 17. An experiment gates a whole server entry

`experiment: "key"` keeps the entry off, and with it its settings, services and
skills, which `definePlugin` lists before `apply` can ask. Reading the
experiment inside `apply` would still show settings that do nothing.

**Checks:** [server entry tests][server], [plugin graph tests][plugins].

## 18. The owner says which parts of its UI can be replaced

`slot({ replaceable: { title } })` marks a part that another plugin can draw
instead. A plugin cannot replace a part that its owner did not mark. The rule
for who draws it is the one that core's exclusive slots use: the person's pick,
then a plugin they installed, then one of bb's own, then the owner's part.

A replacement gets the owner's part as `Original`, which keeps running as its
owner: its services, stylesheet and owned state are not the replacement's. When
a replacement crashes, the owner's part comes back.

**Checks:** [app loader tests][app-loader], [settings tests][choices].

## 19. bb can't lose a part that it can't work without

The plugins that draw the navigation, the thread list and the composer are
required: bb refuses to turn them off and says why. `requiredPluginReason` lists
them. A person changes such a part by picking another plugin for it, which still
leaves bb's own as the fallback.

A required plugin can still be off, from before this rule, or fail to start. The
place where it belongs then says so, with a button that turns it on or restarts
it. That button is in core, so it works when no plugin runs.

**Checks:** [safe mode tests][safe-mode], [notice tests][required].

## 20. A plugin can own tables in bb's database

A feature that lives in a plugin needs its rows next to bb's: to join them with
threads, to save them in one transaction, and to lose them with their thread
while the plugin is off. So bb keeps one database, and each table in it has one
owner. The owner writes to it, and other plugins call a service of the owner.

`Database.open(tables)` makes the tables from their Drizzle definitions and adds
new columns and indexes. It never changes or removes a column, so an older
version of bb can still read the table. A reference to one of bb's tables
cascades or sets null, and has an index, so no plugin can stop or slow down the
deletion of a thread.

For now only the plugins that ship with bb can open tables. The rollback of an
update restores a plugin's own files, and it does not restore shared tables yet.

**Checks:** [table tests][tables], [a bundled plugin with tables][plugin-tables].

## 21. A plugin can save its rows together with bb's change

A plugin that records messages would lose one when bb stops between saving the
message and telling the plugin. `ctx.on("thread-writes/messageSent")` runs while
bb saves, in the same transaction, so both are saved or neither is. We chose this
over a queue of undelivered events: it needs no retries, no event comes twice,
and the plugin's rows are there as soon as the message is.

The cost is that a listener runs inside bb's write. So it is synchronous, only
plugins that ship with bb can use it for now, and when it throws, bb undoes what
that listener wrote and saves the message anyway. The other events of threads
still arrive after the change.

**Checks:** [thread write tests][thread-writes].

## 22. A slot's entries can carry data

An owner that lists entries and draws one of them, such as settings pages or tabs,
needs each one's label and icon before it draws anything. A slot from
`@get-bb/plugin/bb-only` names the type of that data, and the owner reads it
with `useSlotEntries`.

Data is plain values, copied and frozen when the entry is added. Anything that
runs stays in the component, which bb draws as the plugin that it belongs to. So
no function of one plugin runs as another, and a list never loads a component.

**Checks:** [app loader tests][app-loader].

## 23. A core service has the same calls in the app and on the server

`ctx.threads.send(id, input)` is one call with one shape, wherever a plugin runs.
Both sides use the same functions over their own SDK, so they cannot drift apart.
The app adds `observe` for a value that stays current. It leaves out what only the
server can do: events, hooks, registering a provider and following a thread's events.

The code that connects these calls to the app is temporary. bb builds the app side of
a plugin's service from the schemas in its contract, and core services have none yet.
When a core service moves into a plugin, it gets a full contract, and its part of
`app-calls.ts` goes.

This makes the whole SDK object unnecessary in a plugin. It shows nothing about
what a plugin uses, which goes against decision 2. So there is no `useSdk` here, and
`Sdk` is deprecated: only bb's own agent, which calls a method by its name, has it.

**Checks:** [app service tests][app-services].

## 24. An app entry waits like a server entry

An app entry starts when every service in `inject` is there with a version that
fits, and stops when one goes away. Before, it always started: a call to a missing
service failed, and what it added to a missing plugin's slot was never drawn.
`optional` and `ctx.inject` work as on the server.

- The app knows the UI services from the entries it has loaded. The plugin list
  says which server services run. A plugin's own server service never holds back
  its UI, because that UI may be where the missing setting is filled in.
- When an optional service comes or goes, bb applies the whole entry again. A
  child scope would keep the rest of the UI mounted, but every kind of slot would
  need to add and remove single entries. This happens when a plugin is turned on
  or off, not in normal use. While bb starts, an entry waits for optional UI
  that is still loading, so it is applied once.
- bb's own services count as present. The plugins page says what a UI waits for.

**Checks:** [app loader tests][app-loader].

[app-services]: ../../packages/plugin/src/__tests__/app.test.tsx
[thread-writes]: ../../apps/server/test/services/plugins/plugin-thread-writes.test.ts
[tables]: ../../packages/plugin/src/__tests__/tables.test.ts
[plugin-tables]: ../../apps/server/test/services/plugins/plugin-tables.test.ts
[reference]: ../../plugins/bb-guide/skills/bb-plugin-authoring/references/plugin-api.md
[v1]: ../../packages/plugin/src/__tests__/v1-api.test.ts
[contracts]: ../../packages/plugin/src/__tests__/contracts.test.ts
[contract]: ../../packages/plugin/src/__tests__/contract.test.ts
[ai]: ../../apps/server/test/services/plugins/ai-services-provider.test.ts
[server]: ../../packages/plugin/src/__tests__/server.test.ts
[service-versions]: ../../packages/scripts/test/service-versions.test.mjs
[plugins]: ../../apps/server/test/services/plugins/plugin-graph.test.ts
[surface]: ../../packages/plugin-sdk/scripts/api-parity.test.mjs
[services]: ../../packages/plugin-sdk/src/testing/__tests__/service.test.ts
[grants]: ../../packages/plugin-sdk/src/testing/__tests__/next.test.ts
[listeners]: ../../packages/plugin-sdk/src/testing/__tests__/next-hooks.test.ts
[changes]: ../../packages/plugin-sdk/src/testing/__tests__/next-changes.test.ts
[serial]: ../../tests/cordis-trial/serial.test.ts
[identity]: ../../packages/plugin-sdk/src/testing/__tests__/next-install.test.ts
[app-loader]: ../../apps/app/src/lib/plugin-frontend-reload.test.ts
[choices]: ../../apps/app/src/components/settings/PluginChoiceSettings.test.tsx
[safe-mode]: ../../apps/server/test/services/plugins/plugin-safe-mode.test.ts
[required]: ../../apps/app/src/components/plugin/RequiredPluginNotice.test.tsx
