# Plugin API decisions

bb has two plugin APIs. `@get-bb/plugin` is the new one. V1 is the `bb.*` API
in `@get-bb/plugin-sdk`, and it keeps working.

An earlier preview of the new API was part of `@get-bb/plugin-sdk`. It was
removed in December 2026, before any plugin outside bb used it. Decisions 1 to
6 were made for that preview. They still hold, except where a later decision
says otherwise.

Use these decisions when you plan a change, not only when you review its code.
A V1 method tells you **which behavior to keep**, not which name the new API
needs. The [authoring reference][reference] shows how the API reads.

If a proposal conflicts with a decision, say so and get agreement before you
change direction. In the same change, record what replaces the decision, why,
and which tests check the new behavior. An old example is not a reason to
reverse a decision.

The [proposed service graph](design.md) and the [roadmap](roadmap.md) came
before decisions 7 to 26. The API differs from the proposal in two places, which
still need a decision:

| Topic         | Proposal                                        | Implemented                                                                                   |
| ------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Refresh       | A `member/id` path                              | `refresh("member", id)`, and `refreshTags` for every list with a changed item                 |
| Order of work | Pause conversions until the two proofs are done | Both proofs and all bundled entries are done; of the core domains, only AI services has moved |

## 1. Provide services, not an RPC API

A plugin describes what it offers in one `defineService` contract and implements
it with `ctx.provide`. A consumer injects the contract and calls it. So
`bb.rpc.register` becomes a service, **not** `ctx.rpc.register`, and an app calls
`useService(Tally).add(input)` without an RPC client.

RPC is only the transport. The kind of a member says whether it can leave the
process, and a `local` member never does. bb checks inputs and outputs against
the contract. Never send a failed local call again over RPC: that could run one
command twice.

**Checks:** [contract tests][contract], [server entry tests][server].

## 2. A plugin gets only what it declares

`ctx` has no service that the entry did not list in `inject` or `optional`. bb
enforces this when the plugin runs, not only in TypeScript. A listed service
comes whole, with its events and hooks, and only its provider can emit, ask a
hook or refresh. A version that was replaced must not keep any power through a
saved callback.

**Checks:** [server entry tests][server], [plugin graph tests][plugins].

## 3. Keep calls, state and events apart

Call a method for an operation. Use state for a value that must be right after a
reconnect. Use `ctx.on` or `ctx.once` for something that happened, and to answer
a hook. The owner of a hook decides in which order plugins are asked and how the
answers count. There is no separate place for hooks. Do not use an event to find
other plugins, to store state or to send a command.

Keep the scope of a callback. When a machine's worker ends, that is an event of
the service that it ran. A change of a setting is `ctx.onSettingsChange` of the
plugin that owns the setting. Neither becomes a global event.

**Checks:** [server entry tests][server], [app service tests][app-services].

## 4. Pass resource IDs to operations

For threads, projects, environments, hosts, providers and terminals, pass the ID
first: `ctx.threads.send(id, input)`, or `useObserve(threads.observe(id))` in a
component. There are no `byId()` handles, and no second style. An ID says which
resource you mean. It is not a snapshot of it. Keep calls apart that read
different data, such as the queue of one thread and the queue of all threads.

**Checks:** [server entry tests][server].

## 5. Keep configuration status on V1

There is no `status` service to match `bb.status.needsConfiguration`. A required
setting makes the plugin wait (decision 11), and a plugin can draw its own setup
UI. V1 plugins keep the old call.

**Checks:** [plugin graph tests][plugins].

## 6. Prove that old plugins still work

V1 source and V1 bundles that are already built keep working, and nobody has to
build again to stay compatible. A converted plugin keeps what its users see and
do, except for changes that were approved. A finished list of names or a passing
typecheck does not prove that.

**Checks:** follow the [regression procedure](regression.md). Run the same
scenario before and after, check the expected result on its own, and run the
archived bundle without rebuilding it. Put the evidence and the remaining gaps in
the PR. Read [compatibility](compatibility.md) before you change the loader, the
built files or the release policy.

## 7. Ship the API as its own package

`@get-bb/plugin` is the new API, and it starts at 1.0. Until it is stable, new
plugins use V1: `bb plugin new` creates a V1 plugin, and
`bb plugin new --preview-api` creates one on `@get-bb/plugin`. V1 entries run
unchanged in `@get-bb/plugin-sdk` 0.x.

We chose a new package over a new path in the old one. It gives the new API a
clean version number without breaking the major check that every V1 plugin
depends on. The API still changes often, so a new plugin on it could break with
the next update. The [authoring reference][reference] documents it, and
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

## 25. A plugin says who else may use it, and works with their rights

Several people can use one bb. A plugin whose author never thought of them must not
show them anything. So a member without `access` is only for the owner of the bb, and
the same goes for commands, tools, mentions, routes and events.

A contract names a role on a place that the call is about, "everyone", or "own". bb
checks it before the plugin runs, and sends an event only to people who may see it.
The word is part of the contract, so a caller can read it too.

Inside a call, everything the plugin asks of bb has the rights of whoever called.
A plugin that only passes calls on needs no checks of its own, and can't give
somebody more than they have by mistake. `ctx.ownWork` is the way out, and it is easy
to find in a review. `People` gives the rest: who is asking, and may they do this.

bb adds no sandbox. A plugin is code that the owner trusts, and it can still give
away what it knows. Roles are bb's own: a plugin can ask for one, and can't add one.

**Checks:** [plugin access tests][access], [bb's own plugins][bundled-access].

## 26. The parts around a conversation are a plugin

The Info tab, the outline, what a thread belongs to, and the actions of threads and
messages came from `core-contributions` in the app: code that already filled the same
slots as a plugin, but could not be turned off or copied. They are now the bundled Thread page
plugin. The rest of the thread page, the side panel and the composer will join it, so
there is one plugin and not one for each part.

- **Saved data keeps its names.** Folded sections, the Info tab and the quick actions
  of the thread list were saved under `bb--core`. `savedPluginId` gives that name to
  this plugin's parts, so nothing has to be converted and an older bb still finds
  them. Other plugins see the same names, for example in `segments[].key` and as the key of a thread action.
- **Its entries come first.** Entries with the same group and order kept the order
  "bb, then plugins". `plugin-slots.ts` sorts this plugin before the others.
- **The page has private places.** What no public slot covers, such as the cards for
  running work, goes through `ThreadPage` from `@get-bb/plugin/bb-only`. The page passes
  its data as props. Each place goes away when that part of the page is in the plugin.
- **It loads first on a thread.** Like the composer and the thread list, it is among
  the plugins that bb loads before the rest.
- With the plugin off, a thread opens without these parts. Its menu has no Pin or
  Archive then, and those shortcuts do nothing. The CLI still has both. Once this
  plugin draws the page itself, bb needs it, as it needs the thread list.

**Checks:** [Info tab tests][thread-info], [context banner tests][thread-context],
[thread action tests][thread-actions].

[thread-info]: ../../apps/app/src/components/secondary-panel/info/ThreadInfo.test.tsx
[thread-actions]: ../../apps/app/src/components/thread/ThreadActionsMenu.test.tsx
[thread-context]: ../../apps/app/src/components/promptbox/banner/ThreadPromptContextBanner.segments.test.tsx
[access]: ../../apps/server/test/access/plugin-access.test.ts
[bundled-access]: ../../apps/server/test/access/bundled-plugins.test.ts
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
[app-loader]: ../../apps/app/src/lib/plugin-frontend-reload.test.ts
[choices]: ../../apps/app/src/components/settings/PluginChoiceSettings.test.tsx
[safe-mode]: ../../apps/server/test/services/plugins/plugin-safe-mode.test.ts
[required]: ../../apps/app/src/components/plugin/RequiredPluginNotice.test.tsx
