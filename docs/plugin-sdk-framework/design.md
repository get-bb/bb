# One service graph for bb and its plugins

**Accepted direction · BB-92 / BB-204.** Based on Sawyer Hood's _bb plugin
system redesign_. This describes a target, not a shipped SDK. For code that
runs today see [Context authoring](authoring.md) and the [current decisions](decisions.md).
The [roadmap](roadmap.md) defines what would prove this design.

A plugin that asks for `Threads` should not have to know whether it is using
a wrapper around today's server or a new implementation. Neither should
bb's own queue. Both must reach the **same selected provider**.

Ship the contract before moving the implementation. First prove two things:
bb can change an implementation without changing any caller, and an outside
author can extend another plugin without changing bb.

## Design choices

| Question                               | Direction                                                                                                                                                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who can implement a contract?          | Separate the contract from the installed plugin. Allow competing implementations, explicit selection and one active binding per scope. Limit core substitutions to reviewed built-ins initially.                             |
| Where does core live?                  | Put product services in the same graph, initially as built-in wrappers. Keep boot, identity, transport and recovery in the kernel.                                                                                           |
| What happens to the preview migration? | Review the existing Git and PR Status stack separately. Pause further syntax-only conversions. Keep compatibility work and fixes moving.                                                                                     |
| How do we deliver the API?             | Target a separate `@get-bb/plugin` package, prereleases first. Keep `@get-bb/plugin-sdk` available to V1 and compiled preview consumers. Verify package ownership and loader support before committing to a name or release. |

## What changes in the graph

Today [the server resolver](../../apps/server/src/services/plugins/context-services.ts)
skips built-in capabilities when constructing dependency edges. It also
derives a service's provider from the prefix of `plugin-id:service`. The
[client projection](../../packages/plugin-sdk/src/service.ts) derives a
destination from that prefix too. Changing just the server lookup would leave
the app talking to the old owner.

Keep bb's [native loader](native-loader.md). Borrow named services, dependency
lifetimes and scoped effects from [Cordis](https://github.com/cordiverse/cordis/blob/2d9c081/packages/core/src/reflect.ts),
and the separation of contract, provider and consumer from
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/docs/capability-seams.md).
Neither requires a new runtime, decorators, generated clients or a package per role.

```text
bb controls, routes and jobs ─┐
third-party plugins ──────────┼─> contract + scope ─> selected provider ─> implementation
V1 and preview adapters ──────┘                        │
                                                    wrapper today,
                                                    extracted plugin later
```

This is one resolution model, not one process. The server, mounted app
and each machine keep their own lifetimes. The server owns product policy;
the machine executes local work. The kernel supplies trusted caller identity,
grants and routing. A contract import alone grants nothing. For example,
two consumers of `Storage` see their own databases, not a database
belonging to the selected storage provider.

### Contract identity is not package identity

For example, a consumer requires `tasks ^2`. Both of these can satisfy it:

| Installed package | Package version | Contract | Implements |
| ----------------- | --------------- | -------- | ---------- |
| BB Tasks          | 2.4.0           | `tasks`  | 2.0.0      |
| Acme Tasks        | 7.1.0           | `tasks`  | 2.0.0      |

The consumer range applies to the **implemented contract version**. Neither
the provider package version nor the SDK artifact major answers that question.
A provider implementing only `tasks@1.4` cannot satisfy this consumer.

- Publish a contract as a portable export containing its stable identifier,
  version, runtime, members and schemas. It can live in its original package.
  No server startup, private database imports or React implementation in that export.
- Record required ranges, optional dependencies and provided versions in
  build metadata. Diagnose missing or incompatible dependencies before
  activation and verify loaded declarations against the manifest. Match
  separately bundled copies by contract identity, not JavaScript object identity.
- Reserve core contract names. Defining a new contract and implementing an
  existing one are different operations. Reject conflicting declarations and
  ambiguous Context aliases: `tasks/view` and `tasks-view` must not silently
  overwrite `ctx.tasksView`.
- Installations keep distinct IDs, settings and storage. Switching providers
  does not copy data or confer the old owner's identity. A stateful replacement
  needs a compatible store or an explicit migration and rollback plan.

The internal [R2 declarations](../../packages/domain/src/plugin-service-contract.ts)
are data, not a new SDK builder. The [server policy](../../packages/plugin-runtime/src/service-contracts.ts)
checks an imported schema version against its consumer range. A candidate
must satisfy that range **and** the imported major, runtime and referenced
member signatures. A compatible minor may add members. Two copies of the
same version must agree, regardless of object key order. This conservative
structural check does not prove behavior or replace call-time validation.
The [selection tests](../../apps/server/test/services/plugins/service-contracts.test.ts)
exercise one scope without activating code. Live routing remains R3.

The [server builder](../../packages/plugin-build/src/build-plugin-server.ts)
can take a data-only snapshot of those declarations and write `serviceManifest`
in `dist/server.meta.json`. It does not run the entry. Builds without
declarations keep their existing format. The [server preflight](../../apps/server/src/services/plugins/server-service-artifact.ts)
checks the artifact against the package and SDK, then uses the installation
ID and core permissions supplied by the host. Check the loaded export against
that snapshot before applying the entry. This detects drift, not untrusted
module side effects.

The [offline pack test](../../apps/server/test/services/plugins/server-service-artifact.test.ts)
builds each server separately. The alternative provider and reader bundle
the original package's `./api` export. The same reader runs with either
v2 provider alone, including the alternative without the original installed.
Installing both in either order gives the same choices. The [server graph](../../packages/plugin-runtime/src/service-graph.ts)
loads the selected entry, supplies the binding and checks the loaded
declarations before application. This exercises a private host interface,
not public authoring syntax.

For installed servers, the private loader path requires an explicit
`bb.server` of `./dist/server.js`, ES modules and compatible server
metadata with `serviceManifest`. It verifies the file digest again before
activating a waiting entry. A change to a different entry generation requires
a restart. Existing source, V1 and preview entries keep their own paths.

At startup, plan competing offers together before importing any of them.
If a group fails, it must not block an unrelated group or safe mode. Use
the existing plugin status and Context diagnostics for waits. The
[installed tests](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
exercise disable, recovery, restart and a failed dependent during reload.

### Exposing a service from a V1 owner

A V1 plugin can offer a typed read surface before its UI and old callers
have migrated. This is an explicit, provider-only migration path, not
a new Context member. A prebuilt ESM server opts into `v1Owner: true`
**beside** `serviceManifest` in the build options. Its V1 factory receives
the same installed API and returns a `definePlugin` definition over the
store it just opened. A normal service entry never receives the V1 API.
Old artifacts have no marker and their return values are still ignored.

The [declaration check](../../packages/domain/src/plugin-service-contract.ts)
permits only server methods, state and events on this path. It rejects
injections, settings, local handles and machine offers. The host verifies
the returned declaration, refuses exclusive host registrations and stages
both surfaces on one instance. A failed dependent keeps both old surfaces
active. Disable or safe mode retires both. V1 setup may still perform
external work, so keep migrations additive. Do not use this adapter to
count a V1 entry as converted or to expose its private database.

The app build also accepts a `serviceManifest` snapshot. For a prebuilt
`bb.app: "./dist/app.js"` the host validates the declaration against package
identity, the running SDK and reserved names before preparing the server.
It hashes the exact metadata it checked together with the entry and its
chunks. It must not rebuild a precompiled service app as V1. A V1 app
opting into `v1Owner: true` may **only** offer slots, not request services
or offer methods. This permits a page to host contributors without changing
its existing grants. App settings and direct machine requirements are not
supported by this adapter. A declaration alone neither activates an app nor
gives it a server caller identity.

### Selection and many-provider services

Keep the current compatible selection when another implementation appears.
Use a declared default or a sole eligible provider on first resolution;
otherwise report the choices and wait. Never break ties by install order.
`bb plugin use tasks acme-tasks` and the Installed Plugins selector call
the same product SDK operation, `plugins.experimental_useServiceProvider`.
The plugin-facing V1 SDK does not gain this control. `bb plugin graph`
lists server offers and their installed IDs. Validate all affected consumers
before persisting the choice. A failed switch leaves the previous selection
in effect.
Key observations by binding generation and caller scope as well as input:
after a switch, discard the old provider's cached results and resubscribe.
Do not show the previous user's or provider's data while the new read loads.

One selected **registry** can still have many contributors. For example,
`ctx.providerUsage.register({ id: "codex", list })` adds a source, not a
second implementation of the registry. Bind its caller and lifetime at
registration. Remove it on withdrawal. The registry defines enumeration,
duplicate IDs and partial-failure behavior. Do not replace lookup with
broadcasts or make authors discover transport endpoints.

## Writing a plugin

Examples below are proposed syntax, not runnable examples for the current
preview. Import `definePlugin` from `@get-bb/plugin/server`,
`@get-bb/plugin/app` or `@get-bb/plugin/host`. Export one definition per
entry. Declare `inject`, `optional`, `provides` and settings beside `apply`,
not in a separate export that a build could drop. Keep React helpers out
of server and worker imports. Shared code can be an ordinary module.

| Member   | Purpose                                    | Consumer                                                                      |
| -------- | ------------------------------------------ | ----------------------------------------------------------------------------- |
| `method` | A request addressed to one owner           | `await ctx.tasks.create(input)`                                               |
| `state`  | A current value, including after reconnect | `await ctx.tasks.get(id)` on the server; `useObserve(tasks.get(id))` in React |
| `event`  | Something happened                         | `ctx.on("tasks/changed", fn)`                                                 |
| `hook`   | A contribution or decision with a result   | `ctx.on("threads/beforeDispatch", fn)`                                        |
| `slot`   | A place the owner renders UI               | `ctx.tasksView.detailSection.add(...)`                                        |
| `local`  | An in-process operation                    | `ctx.storage.sqlite()`                                                        |

`ctx` has the injected services plus `settings`, `signal`, `log`, `on`,
`provide`, `inject`, `effect` and `pluginId`. No general-purpose RPC client.
Use ID-first operations. Declare runtime schemas for data crossing a process,
including hook answers. Keep slots in the app and local members in process.
Do not turn a failed local call into a remote retry.

**Inject the whole public service.** `inject: [Threads]` gives the consumer
the Threads surface available in that runtime, including its listeners.
There is no separate member-permission language. Only the provider handle
returned by `ctx.provide` can emit, ask hooks or refresh that service. Check
undeclared access and retired handles at runtime too. This is not a sandbox.

Injection does not make every operation public to every caller. Expose
end-user methods and reads through the SDK and CLI, with the same identity,
validation and policy as the UI. For example, `bb plugin call tasks create`
must not bypass project access checks. Private local helpers stay private.
The [private package](../../packages/plugin/README.md) opts server methods
and reads into owner access with `user: true`. This is not a member grant
list for injected plugins. The host derives the user from the request.
The owner UI, `bb plugin call` and `plugins.experimental_callService` share
one path. No plugin API can ask to run as a user.

For **installed app entries**, the browser host uses a private binding
catalog rather than the owner call API. The server derives the plugin ID
and its requirements from the installed app snapshot. A binding names one
consumer generation, one compatible selected provider and the signed-in
owner. The caller inside a method is the **plugin**, not that user. Never
take a caller ID from an app request or use a V1 plugin attribution header
to create a binding.

The [host adapter](../../apps/server/src/services/plugins/app-service-bindings.ts)
accepts single commands, batches keyed state reads and streams only requested
state invalidations and events. Neither local handles nor server decisions
cross that boundary. An invalid read cannot turn a batch into a command.
Cancellation, reload or replacement invalidates outstanding work and ends
watches. After reconnect, establish watches before refreshing observations;
do not replay commands or historical events. These messages are host
transport, not author-facing operations or another form of `ctx.on`.

The browser graph keeps a separate edge per installed reader. Two apps
using the same service do not share a binding, an observation cache or
a batch of reads. Commands require a committed reader. A missing required
binding keeps the entry cold, and optional subscriptions end with their
child scope. Only active observations and event listeners need a stream.
A stream opening after the first read triggers a catch-up read; an update
for `list/p` then refreshes all active filters for `p` but not `pp`.

[Installed service apps](../../apps/app/src/lib/installed-service-apps.tsx)
load lazily. Only a marked asset URL requests the private catalog; the URL
does not confer any grant. Check the installation and bundle hash before
import, and the actual exported manifest before activation. Never try a
marked bundle as a V1 entry on failure. A page explicitly built as a V1
owner may export `v1App(Root)` alongside its slot-only service definition.
Use `Root` to render the page's outlets under the installed owner. Existing
V1 registrations stay local to that page; do not pass a V1 builder to a
consumer. This adapter does not run content scripts.

### State follows resources

```ts
export const Tasks = defineService("tasks", {
  openCount: state({ output: Count }),
  get: state({ id: TaskId, output: Task.nullable() }),
  list: state({ id: ProjectId, input: Filters, output: TaskPage }),
  create: method({ input: NewTask, output: Task }),
  changed: event(TaskChange),
});
```

```ts
export default definePlugin({
  inject: [Storage],
  provides: [Tasks],
  apply(ctx) {
    const db = openTasksDb(ctx.storage);
    const tasks = ctx.provide(Tasks, {
      openCount: () => db.countOpen(),
      get: (id) => db.get(id),
      list: (projectId, filters) => db.list(projectId, filters),
      async create(input) {
        const task = await db.insert(input);
        tasks.refresh("openCount");
        tasks.refresh(`list/${task.projectId}`);
        tasks.emit("changed", { id: task.id, kind: "created" });
        return task;
      },
    });
  },
});
```

A server read returns a snapshot. The app projection returns an observable;
`useObserve` subscribes to it. No object has to be both a promise and a
subscription. Keep the cache key precise, including filters and page cursors,
even when one refresh targets several keys.

| Provider calls                   | What becomes stale within that binding                            |
| -------------------------------- | ----------------------------------------------------------------- |
| `tasks.refresh("openCount")`     | The count only                                                    |
| `tasks.refresh("get/task_1")`    | Task 1, not its neighbours                                        |
| `tasks.refresh("list/proj_123")` | Every loaded page and filter for project 123, not another project |
| `tasks.refresh("list")`          | All lists, not individual tasks or the count                      |

Derive valid paths from state declarations. Parse the member and the ID,
not a string prefix: `proj_1` must not match `proj_10`. Check the member
and ID schema at runtime as well as in types. Specify a round-trip encoding
for IDs containing separators before stabilizing the API. Do not expose a
second arbitrary tag vocabulary.

When a task moves, refresh its detail and both projects' lists after commit.
Coalesce overlapping refreshes; preserve keyed batching and release watches
when the last observer leaves. Reconnect rereads state, not historical
events. A consumer that must never miss a deletion needs reconciliation or
a durable cursor, not just `tasks/changed`. Preserve old clients' silent
watch acquisition and combined refreshes in the compatibility adapter.

### The owner asks hooks and renders slots

```ts
export default definePlugin({
  inject: [Threads],
  settings: {
    max: { type: "number", label: "Threads running at once", default: 4 },
  },
  apply(ctx) {
    ctx.on("threads/beforeDispatch", async () => {
      const running = await ctx.threads.listRunning();
      return running.length < ctx.settings.max
        ? { action: "proceed" }
        : { action: "wait", reason: `${ctx.settings.max} threads running` };
    });
    ctx.on("threads/idle", () => ctx.threads.recheckQueue());
  },
});
```

The Threads provider iterates live listeners in order. Dispatch collects
waits, stops on rejection and fails the attempt on an invalid answer. Queue
rechecks schedule work rather than waiting on the dispatch lock. Preserve
the [different decision policies](dispatch-inventory.md); don't expose a
menu of dispatch modes. Hook results are not events to replay.

Settings are validated, scoped and live by default. A capacity change
must also schedule a queue recheck. Keep the old value on invalid input.
Wait visibly for missing required configuration, and reapply only when
an activation-sensitive setting requires it. Keep V1 setup reporting for
cases that settings alone cannot represent; no new `ctx.status`.

For [issue #9937](https://github.com/get-bb/bb/issues/9937), Tasks declares
and renders the outlets, while another installed package fills them:

```tsx
export const TasksView = defineService(
  "tasks/view",
  {
    detailSection: slot<{ taskId: string }>(),
    rowBadge: slot<{ taskId: string }>(),
  },
  { on: "app" },
);

function TaskDetailExtras({ taskId }: { taskId: string }) {
  return <Outlet of={TasksView} slot="detailSection" props={{ taskId }} />;
}
```

```tsx
import { TasksView } from "@get-bb/tasks-api";
import { Links } from "./api";

export default definePlugin({
  inject: [TasksView, Links],
  apply(ctx) {
    ctx.tasksView.detailSection.add({ id: "blockers", component: Blockers });
    ctx.tasksView.rowBadge.add({ id: "blocked", component: BlockedBadge });
  },
});

function Blockers({ taskId }: { taskId: string }) {
  const result = useObserve(useService(Links).blockers(taskId));
  if (result.status !== "ready" || !result.data.length) return null;
  return <p>Blocked by {result.data.join(", ")}</p>;
}
```

The [contract-only package](../../packages/tasks-api/README.md) is the
private distribution pilot for these exports. It is independent of the
forkable Tasks package and does not require React for server readers.
The [packed consumer](../../packages/tasks-api/test/packed.test.ts)
checks declarations and runtime snapshots without installing Tasks.

The extension's server injects `Storage` and `Tasks`, owns the links and
provides `Links`. It needs supported reads and change events, not a copied
RPC schema, label writes or DOM edits. Resolve hooks in the contributing
plugin's context, not the outlet owner's. Contributions are additive unless
the owner explicitly supports replacement. Reuse the child outlets already
shared by [Git](../../plugins/git/app.tsx) and
[PR Status](../../plugins/github-pr-status/app.tsx).

### Machine calls are still scoped to one host

```ts
export const Awake = defineService(
  "keep-awake/machine",
  { setEnabled: method({ input: WakeOptions, output: Support }) },
  { on: "host" },
);
```

A server entry with `inject: [Awake]` calls it directly:

```ts
await ctx.keepAwakeMachine.setEnabled(hostId, { enabled: true });
```

The host entry provides `Awake`. An offline machine is not a missing
contract: the server plugin remains active and the call reports which
machine is unavailable. Preserve timeouts, cancellation and worker exit
scope. Reconcile current desired state on reconnect; never replay an
interrupted command implicitly.

The [opt-in Keep Awake pilot](../../packages/plugin-pilots/README.md)
shares its controller and reconciliation policy with the shipped plugin.
It checks the current hold before changing it and listens to exits only
from the selected worker generation.

## Lifecycle and replacement

1. Check required contracts, versions, settings and cycles. The Plugins
   page and CLI should name the missing requirement, for example
   “needs tasks ^2, found 1.4”. Follow a declared optional service with
   `ctx.inject([Tasks], child => ...)` only while a committed provider exists.
2. Prepare the candidate and affected dependents against a private view of
   the graph. No public listeners, registrations or invalidations from a
   failed draft. Discard it in reverse order, leaving existing bindings live.
3. Publish the routing change as a unit. Start committed effects, update
   optional consumers and retire the old dependents before their provider.
   Revoke saved callbacks and check generation on both sides of an await.
   Remote clients must rebind or reject stale results, not mix generations.
4. On withdrawal, abort scoped calls and subscriptions and release owned
   registrations. `ctx.effect` owns work outside the framework, including
   cleanup. It does not make arbitrary external work transactional.

The private [runtime package](../../packages/plugin-runtime) shares the
planner and transaction code across runtimes. The host supplies settings
storage, instance lifecycle and core-name policy. The [browser bundle test](../../packages/plugin-runtime/test/browser.test.ts)
runs the same graph without Node globals. Each mounted scope needs its own
graph, not a shared process-global service table.

The [binding plan](../../packages/plugin-runtime/src/service-plan.ts)
maps required contracts to installed owners. It shares [dependency traversal](../../packages/plugin-runtime/src/service-dependencies.ts)
with the native Context loader. Only required edges determine startup,
waiting and cycle detection. A switch prepares the new graph in dependency
order and retires the old graph in reverse dependency order. Optional
listeners follow committed changes; they do not force a parent restart.

**Atomic routing is not universal rollback.** A database migration, a sent
message or a claimed port cannot be undone by restoring a pointer. Keep
schema changes additive through rollback. The [current loader](../../apps/server/src/services/plugins/plugin-runtime.ts)
rejects overlapping groups with [exclusive registrations](../../apps/server/src/services/plugins/plugin-api.ts).
Prove a handoff for each such resource or defer the switch until restart.
Do not promise to swap active turns. Report post-commit failures explicitly.

Named [background services](../../packages/plugin/src/background.ts)
use a narrower handoff than general effects. Registration is private to
the draft. Withdrawal cancels the previous attempt and any pending restart.
Publication installs the new records; the supervisor starts them only
after the graph has retired the old instances. A stop timeout degrades
the plugin and withholds the replacement worker. Reload after the old
attempt exits. This is post-commit failure, not rollback of the graph.
Cron uses the existing persistent schedule and in-flight claim per name.

## What stays in core

Keep the loader and graph, sign-in and connections, database connection and
migration runner, install/update/rollback, settings storage, safe mode and
the recovery UI usable when every optional plugin is broken. Required
services cannot be removed without a replacement. Safe mode uses built-in
providers. Private access to existing core dependencies is restricted to
trusted wrappers, not granted by naming a service or claiming an ID.

The first server wrapper, [storage/kv](../../apps/server/src/services/plugins/builtin-service-sources.ts),
uses the same private key-value operations as V1. The graph binds the
installed caller's namespace. Drafts may read but cannot write. There is no
service that returns the database connection. The wrapper starts independently
of installed entries, so two readers sharing storage do not share a failure
boundary. Safe mode withdraws suppressed providers together and considers
all their offers together on recovery, just as on cold start.

[Storage.sqlite](../../apps/server/src/services/plugins/service-sqlite.ts)
is a second, independent grant. During activation the caller registers a
snapshot of its migrations and receives a local facade, not a connection.
All draft entries must finish preparing before the host opens the plugin's
own store and runs the standard hash-checked migrations. SQL execution
through the facade waits for commit. Statements and transaction functions
check generation lifetime on every use. The host closes its own handles.
A later failure in a different store or in persistence can leave a completed
migration in place; migrations must remain additive. These are lifecycle
and API boundaries, not a sandbox for arbitrary Node code.

For example, a built-in wrapper can initially forward thread reads and
sends (other contract members omitted):

```ts
export default definePlugin({
  inject: [CoreDeps],
  provides: [Threads],
  apply(ctx) {
    const core = ctx.coreDeps.get();
    ctx.provide(Threads, {
      get: (id) => readThread(core, id),
      send: (id, input) => sendMessage(core, id, input),
    });
  },
});
```

`CoreDeps` is a temporary, built-in-only binding. The wrapper must call
the underlying implementation, not a public route that resolves `Threads`
again. To extract it, replace the implementation and drop `CoreDeps`.
Consumers still call `ctx.threads.send(id, input)`.

A domain is **wrapped** when plugins can use a contract over today's code.
It is **routed** when bb itself uses the selected binding for that behavior.
Only then can provider substitution be meaningful. It is **extracted** when
the implementation lives in a plugin. Extraction alone does not prove
replaceability: require a caller audit, behavior suite and recovery test.
For example, changing the AI provider must affect bb's
[task execution](../../packages/ai-services-plugin/src/ai-tasks.ts) as well as
plugin callers, not just a new wrapper.

The [delivery plan](roadmap.md) separates those proofs from package launch,
first-party adoption and retirement of the old SDK.
