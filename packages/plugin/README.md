# Plugin contracts (private experiment)

This workspace is not published. Keep using `@get-bb/plugin-sdk` for V1
and the shipped Context preview. See the [redesign](../../docs/plugin-sdk-framework/design.md)
for the target and the [roadmap](../../docs/plugin-sdk-framework/roadmap.md)
for the remaining runtime proofs.

Try the [private service starter](../../docs/plugin-sdk-framework/service-preview.md)
with a local tarball. It covers a shared contract, a KV-backed server,
a settings section, owner calls, packaging and rollback.

A contract export should import neither its server nor its UI:

```ts
import { defineService, event, method, state } from "@get-bb/plugin";
import * as v from "valibot";

export const Tasks = defineService(
  "tasks",
  {
    list: state({
      id: v.string(),
      input: v.object({ page: v.number() }),
      output: v.array(v.string()),
    }),
    create: method({ input: v.string(), output: v.string() }),
    changed: event(v.object({ id: v.string() })),
  },
  { version: "2.0.0", range: "^2" },
);
```

`describeServices({ inject: [Tasks] })` produces the data-only build
manifest. The version belongs to the **contract**, not the package that
implements it. The defaults are server, 1.0.0 and a caret range starting at
the declared version. Use Standard Schema v1 validators with JSON Schema
export support or synchronous Valibot schemas. Local operations and app
slots stay in process. A type-only signature cannot check their semantics.

For a keyed state member, refresh the member alone or the member plus
one ID segment. Use `encodeURIComponent` on the ID exactly once, so
`get/task_a%2Fb` addresses `task_a/b`. IDs must be nonempty strings that
validate synchronously without transformation. An ID names every filter
and page of that ID, not other IDs with the same prefix. Event names are
not refresh paths. Only the provider may refresh.

## Server entries

Default-export one definition. Its `services` snapshot is the build input;
the installed loader preflights that data before importing the entry, then
compares the loaded definition with it. This is still a programmatic build
path, not a change to the stable CLI scaffold.

```ts
import { definePlugin } from "@get-bb/plugin/server";
import { Tasks } from "./api.js";

export default definePlugin({
  inject: [Tasks],
  apply(ctx) {
    ctx.on("tasks/changed", ({ id }) => ctx.log.info(id));
    ctx.effect(() => {
      const timer = setInterval(() => {
        void ctx.tasks.list("proj_1", { page: 1 }).catch((error) => {
          if (!ctx.signal.aborted) ctx.log.warn(String(error));
        });
      }, 30_000);
      return () => clearInterval(timer);
    });
  },
});
```

Declare `provides: [Tasks]` to implement the service. In `apply`,
`ctx.provide(Tasks, implementation)` returns the only handle that can
refresh state, emit events or ask hooks. Method functions receive the
installed caller and lifetime as `this.pluginId` and `this.signal`.
Use ordinary methods rather than arrow functions if you need that receiver.
A hook owner iterates `handle.listeners("beforeDispatch")` in registration
order and decides when to stop. Each callable has a read-only `pluginId`
from the contributing entry. An owner that needs a different order can
sort a copy, as the [retry policy](../plugin-pilots/retry/server.ts) does
to preserve the earlier contributor order. No listener or notification
is published from a discarded version.

Declare `optional: [Tasks]` instead of `inject` to use
`ctx.inject([Tasks], child => ...)`. The parent remains active when Tasks
disappears. The child loses access on replacement or withdrawal. Return
a cleanup from the callback for work outside the framework.

### Fresh installations

Inject `PluginLifecycle` from `@get-bb/plugin/lifecycle`. Register a
listener during `apply` for initial setup **of your own plugin only**.

```ts
ctx.on("plugin/install", ({ pluginId }) => {
  ctx.log.info("Installed " + pluginId);
});
```

The host captures listeners on a fresh installation, then invokes them
in order after activation. A listener failure is logged and does not
roll back the install or skip later listeners. Installation stops waiting
after the shared host timeout (normally 30 seconds). Respect `ctx.signal`.
Removing and installing again counts as fresh; updates, reload, enable,
restart and delayed dependency availability do not. Use migrations or
an idempotent activation step for required initialization. An install
listener is not a migration and is never replayed to a replacement.

### Running a supervised job

Inject `Background` from `@get-bb/plugin/background` in a server.
Register your job in `apply`, not inside an effect or a callback.

```ts
ctx.background.service("capacity-detector", async (run) => {
  run.effect(() => ctx.on("hosts/changed", onChange));
  await detect(run.signal);
});
ctx.background.schedule("trim", "0 2 * * *", (run) => trim(run.signal));
```

This example also needs `Hosts`. See the [detector](../plugin-pilots/concurrency/server.ts).
Use `run.signal` for one attempt and `ctx.signal` for the whole plugin.
`run.sleep(ms)` resolves on timeout or cancellation; omit the delay to
wait for cancellation. Attempt cleanup runs in reverse order before the
supervisor restarts a crashed job. Returning normally stops it. Cron is
server-local, persisted by plugin and name, with no concurrent runs of
the same schedule. Inspect names and state with `bb plugin list`.

Failed drafts start nothing. Named services start after the old generation
retires. If a worker ignores cancellation, a reload reports the failure
and does not start another copy. Once the worker exits, reload again.
Routing has already changed at this point; other effects are not rolled back.

During replacement or disable, the host cancels the old named service
attempt after preflight succeeds and just before routing changes. A
synchronous `run.signal` abort handler can checkpoint its SQLite work and
request a child stop. Do not wait before doing this: a continuation or
disposer cannot use a withdrawn grant. A command sent before withdrawal
may still complete even if the caller can no longer read its reply.
Reconcile persisted claims on startup. This is not a shutdown guarantee
for crashes or a callback for scheduled jobs.

### Contributing a CLI command

Import `Cli` from `@get-bb/plugin/cli` and include it in the server's
required services. Call `ctx.cli.register({ name, summary, run })` once
during `apply`, not in an effect. The same registrar as V1 handles help,
command names, cancellation and output limits. Registration is local
to the preparing server instance; a rejected upgrade preserves the old
command. Neither browser clients nor user service calls can register
commands. Keep the command handler and the UI on the same implementation.

See [Keep Awake](../plugin-pilots/keep-awake/server.ts) for sharing a
`defineCli` parser with a preview entry. The private pilot bundles the
helper in its [server build](../plugin-pilots/keep-awake/build.ts); the
CLI contract itself has no dependency on the old SDK.

### Serving HTTP and WebSockets

Use the server-only `Http` grant from `@get-bb/plugin/http` when a
client needs a real HTTP endpoint, not to call another plugin. For calls
between plugins, declare and inject a service. Register in `apply`:

```ts
ctx.pluginHttp.route("GET", "/progress", async ({ caller, signal }) => {
  if (caller.kind !== "owner") return new Response(null, { status: 403 });
  return Response.json(await progress(signal));
});
ctx.pluginHttp.websocket("/events", ({ signal }) => ({
  onOpen(peer) {
    if (!signal.aborted) peer.send("ready");
  },
}));
```

The host mounts each exact path under `/api/v1/plugins/<id>/http`.
Use the default local access policy unless the endpoint requires a
different policy. HTTP routes also support `oauthScope` with local
access. A public (`none`) endpoint must verify requests itself.

An HTTP handler receives a Fetch `request`, the host-resolved `caller`
and a `signal` for disconnect or replacement. A machine caller may
have no host ID. Return a `Response`; a stream is cancelled on withdrawal.
Socket factories receive `request`, `headers`, `url` and the generation
signal. Use `onClose` for connection-specific cleanup. Never retain a
peer across reloads; the host closes retired connections with code 1012.

For plugin diagnostics, use `ctx.log.debug`, `info`, `warn` or `error`
with a string. The host assigns the plugin ID. Read the resulting tail
with `bb plugin logs <id>`. Do not log request headers or sensitive data.

### Composer mentions and AI models

Register these independent, server-local contributions during `apply`.
The host supplies your plugin ID. Registering a contribution does not
grant the rest of the feature.

```ts
import { Mentions } from "@get-bb/plugin/interactions";

export default definePlugin({
  inject: [Mentions],
  apply(ctx) {
    ctx.interactionsMentions.register({
      id: "notes",
      label: "Notes",
      triggers: ["#"],
      search: ({ query, projectId, signal }) =>
        searchNotes(projectId, query, signal),
      resolve: async (id) => ({ context: await readNote(id) }),
    });
  },
});
```

Use an ID with letters, digits, underscores or hyphens. Search returns
rows with an `id` and `title`, optionally `subtitle` and `icon`. Project
and thread IDs can be null. Observe the search signal: a newer query,
a disconnect, the two-second limit or retirement can cancel work.
Resolution receives your local item ID, without the provider prefix.
Return nonempty text and optionally `images` for the agent. Failure to
resolve blocks the send. This grant cannot open a question form.

To **offer** text generation or transcription, inject
`ModelContributions` from `@get-bb/plugin/ai-services` instead:

```ts
const offer = ctx.aiServicesModels.register({
  id: "example",
  displayName: "Example",
  complete: (prompt, { signal }) => generate(prompt, signal),
  transcribe: (file, { hint, signal }) => transcribe(file, hint, signal),
  status: async () => ({ ready: true }),
});
```

Supply at least one of `complete` or `transcribe`; readiness is optional.
Pass the signal on to the underlying work. The contribution appears
only on commit. `offer.dispose()` withdraws just that registration;
otherwise the host removes it on retirement. The ID is local to this
plugin; `automatic` and `off` are reserved. Registering a model does not
grant `AiServices`, change task selections or replace the catalog.

### Selecting tools for a thread

Inject `Agents` from `@get-bb/plugin/agents` on the server. Declare tools
during `apply`. A tool's input must validate with Standard Schema v1 and
export a JSON Schema that can be shown to the model. Use representable
Valibot or Zod schemas; leave transformations like trimming to the
handler if they cannot be described. The handler receives validated
values, the thread, project and call IDs, and a signal for cancellation
or retirement.

```ts
ctx.agents.tool({
  name: "show_note",
  description: "Look up a note in this thread",
  input: v.strictObject({ id: v.string() }),
  execute({ id }, call) {
    return readNote(call.threadId, id, call.signal);
  },
});
ctx.on("agents/configure", ({ origin }) => ({
  tools: origin.pluginId === ctx.pluginId ? [] : ["show_note"],
  skills: [],
}));
```

Without a selector, registered tools are listed normally. A single
selector can return tools, skill names and optional instructions for
**this plugin**. It sees only `thread.id`, `project.id` and
`origin.pluginId`. Unknown names, duplicate selectors, invalid answers
and answers taking longer than five seconds contribute nothing for that
plugin. This is selection, not authorization. Check ownership and
constraints again when executing. An override `{ name, parameters }`
describes the schema shown to the model, not a new input parser.
[Workflows](../../plugins/workflows/src/tools.ts) uses this to request a
specific result on a worker and verifies it against the stored schema.

### More session contributions

These separate contracts also come from `@get-bb/plugin/agents`. Choose
the smallest input you need.

- `AgentInstructions`: answer `agents/instructions/section` with a
  string or `null`. Receives only `{ threadId, projectId }`. Sections
  are ordered by plugin ID, capped at 32,768 characters and separate
  from tool-specific instructions and the selector's instructions.
- `AgentSessions`: answer `agents/sessions/configure` **instead of**
  `agents/configure` to select with a full session. A session has
  `thread`, `project`, `origin`, `provider` (model and capabilities),
  `environment` and `host` (both null for server placement) and frozen
  `pluginMetadata` for this plugin. Validate metadata as untrusted
  input. Registering both selectors rejects the selection for this
  plugin, not the other contributions.
- `AgentServers`: answer `agents/mcp/servers` with `null` or up to
  16 HTTP MCP servers for a machine session. Use either an absolute
  `url` or one of this plugin's HTTP routes, not both. Route registration
  needs `Http` separately. Names must be unique. The first plugin by
  ID wins across plugins. Running sessions keep their original servers.
- `AgentSources`: call `ctx.agentsSources.register({ list, execute })`
  once during activation. A synchronous `list(session)` returns `null`
  or `{ tools, namespaces? }` with at most 128 entries each. Tools name
  their namespace if any and carry a description and object JSON
  `inputSchema`. Validate the raw input inside `execute(name, input, call)`.
  Calls use the current listing for that thread. The host marks these
  tools as alternatives to the same plugin's MCP servers on bridges
  that support them. Server sessions keep namespaces; machine tools
  are flat.

The three hooks can answer asynchronously. Duplicate, malformed, timed
out and retired answers are omitted for that plugin and decision. A
source instead registers a pair of local functions; listing and calling
a tool are different operations.

## Exposing an operation to the owner

A server method or state is not automatically callable by an end user.
To expose one, declare `user: true` alongside its schemas. For example:

```ts
list: state({ user: true, id: ProjectId, input: Filters, output: TaskPage });
```

The provider receives either `this.pluginId` from injection or
`this.userId` from a signed-in owner call, never both. Check the caller's
project access in the handler before touching data. The caller cannot
supply that identity in place of the host. A local helper, slot, event
or hook is never an owner operation.

The selected provider's operations appear in Installed Plugins and
`bb plugin graph`. The product SDK and CLI take separate IDs and inputs:

```ts
await bb.plugins.experimental_callService({
  contractId: "tasks",
  member: "list",
  id: "proj_1",
  input: { page: 1 },
});
```

```sh
bb plugin call tasks list --id proj_1 --input '{"page":1}'
```

Add `providerId` or `--provider` to fail if the selection has changed.
The host never retries a failed method against another implementation.
A late failure does not mean a write was rolled back.

## Test a server implementation

Use `testProvider` from `@get-bb/plugin/testing` in a test process.
Pass the contract, the **same implementation** you pass to
`ctx.provide` and a synthetic caller. Use only fakes for storage,
accounts, the OS and any other external effects. The helper invokes
your code; it does not sandbox it.

```ts
import { testProvider } from "@get-bb/plugin/testing";
import { Message } from "./services.js";
import { messageProvider } from "./provider.js";

const writes: string[] = [];
const implementation = messageProvider(
  {
    async get() {
      return writes.at(-1);
    },
    async set(_key, value) {
      writes.push(String(value));
    },
  },
  () => {},
);
const client = testProvider(Message, implementation, {
  pluginId: "reader",
  signal: new AbortController().signal,
});
await client.save("New message");
```

Use a `userId` **instead of** a `pluginId` to get only user-facing
methods and states. IDs, input and output pass through the normal
validators. A local operation stays local. Aborting does not undo a
write. In the private starter run `npm test` for a user example that
checks rejection, call count, refresh order and readback. Compare the
same scenarios against each candidate and the expected results.

This is not a Context or a grant. It does not simulate activation,
event delivery, provider selection, storage transactions, reconnect or
transport. Check those separately against a real installation before
claiming compatibility.

## Server settings

Include settings on the definition, next to `inject` and `apply`. The
host reads the descriptors from the artifact before importing the entry,
so Installed Plugins, `bb plugin config` and the product SDK can show
configuration even when a required value is missing.

```ts
settings: {
  region: { type: "string", label: "Region", required: true, restart: true },
  max: { type: "number", label: "Capacity", default: 4 },
  maximumWait: {
    type: "select",
    label: "Maximum automatic wait",
    options: ["6 hours", "24 hours", "No limit"],
    default: "6 hours",
  },
},
```

For this example `bb plugin graph --json` shows `restartSettings: ["region"]`
and, until configured, `waitingReason: "Waiting for setting: region"`.
These optional fields appear under the installed entry's `context` in
`sdk.plugins.list()`. They contain no setting values. A waiting entry may
also be on standby or blocked by another service. Check the selected
provider before changing configuration. The settings page shows the
reason and marks restart fields before you edit them.

Read `ctx.settings.max` at the point of use. For changes that should
schedule other work, register `ctx.settings.onChange((next, previous) => …)`
during activation. The callback belongs to this generation. Equal effective
values do not notify. A change to a `restart` field prepares the entry and
its required dependents with the new values. Failure preserves both the
running group and the previous saved settings. A reset restores the default;
it cannot clear a required field without a usable default.

Use `integer: { min: 1, max: 32 }` on a `type: "number"` field to
require a whole number between those bounds, inclusive. Both bounds
must be safe integers, as must the default if set. A fractional or
out-of-range update rejects the entire patch. If a saved number no
longer fits after an upgrade, the plugin waits for configuration
before import. Set a valid value or reset it in Installed Plugins or
with `bb plugin config`. Ordinary numbers still allow fractions.

A `select` field requires a nonempty list of distinct nonblank strings.
Its default, if present, must be one of them. The list is checked during
artifact validation; a bad update preserves the last valid selection.
With the options above, `ctx.settings.maximumWait` is typed as
`"6 hours" | "24 hours" | "No limit"`. Use the dropdown in Settings or
pass the exact value to `bb plugin config demo set maximumWait "No limit"`.

These descriptors support non-secret string, number, boolean and select settings.
Never put a credential in a default or a plain string setting. The V1
settings and setup path is unchanged.

## Listening to lifecycle events

For a snapshot at a transition rather than a change notification,
inject the relevant contract from `@get-bb/plugin/lifecycle`. These
events grant no commands and do not decide whether a transition occurs.

- `ThreadLifecycle`: `ctx.on("threads/lifecycle/idle", ({ thread, lastAssistantText }) => …)`.
  The same prefix accepts `created`, `active`, `failed` (with `error`),
  `archived`, `unarchived`, `deleted`, `parentChanged` (with
  `previousParentThreadId`), `read` and `events` (with `sequence`).
  Include hidden threads in your policy. A deletion is a soft deletion.
- `MessageLifecycle`: `threads/queue/lifecycle/queued`, `dispatched`
  and `cancelled` carry each queued `entry`. A group still reports
  each row in order. A queued row can be announced again if its wait
  changes. Dispatch is already decided by the time a notice arrives.
- `TurnLifecycle`: `threads/turns/failed` includes the request ID,
  attempt, origin, input acceptance, provider error and rate limits.
  `threads/turns/settled` carries a thread and an outcome. A cancelled
  queue row supplies its `entry`, not the text of a completed turn.
- `InteractionLifecycle`: `interactions/lifecycle/pending` carries
  `thread` and `interaction`. Validate opaque request data before use.
  This event grants neither a response method nor permission to render.
- `EnvironmentLifecycle`: `environments/lifecycle/removed` reports
  `removal`, including the original path and whether the provider owns it.
- `HostLifecycle`: `hosts/lifecycle/deleted` carries the last `host`
  record. It is not an offline or reconnect event.
- `TerminalLifecycle`: `terminals/lifecycle/input` reports the
  `terminal` session on accepted input, not the keystrokes.

Delivery is deferred. The plugin that spawns or forks a thread can
record its ID before its listeners see that thread's failure. Snapshot
listeners do not replace the narrower `Threads` events used by queue
and retry policies.

## Delaying thread removal

When cleanup needs time, inject `ThreadRetention` from
`@get-bb/plugin/lifecycle`. Answer `threads/retention/beforePurge` with
`{ action: "wait" }` or `{ action: "proceed" }` for the given
`{ threadId, projectId }`. The thread is already hidden. This grants
neither deletion nor export. Keep the handler idempotent: until all
active listeners agree, later sweeps can ask again. Throwing, timing
out or returning an invalid decision keeps the rows. Disabling the
plugin withdraws its hold. This is not a durable backup guarantee.

No purge recheck command is needed. `ctx.threads.recheckQueue()` schedules
reevaluation of dispatch waits, not physical removal.

## Listening for resource changes

Inject the relevant contracts from `@get-bb/plugin/changes`. Each
grants events, not resource commands. Use `ctx.on` with the event path:

```ts
const off = ctx.on(
  "threads/changes/changed",
  ({ changes, metadata }) => logChange(changes, metadata?.timelineSequence),
  { id: threadId, signal: view.signal },
);
```

`ThreadChanges`, `ProjectChanges`, `EnvironmentChanges` and `HostChanges`
use `threads/changes/changed`, `projects/changes/changed`,
`environments/changes/changed` and `hosts/changes/changed` respectively.
Pass a nonempty `id` for a detail subscription. Omit it for the SDK's
list subscription, which need not include detail-only changes. Call
`off()` or abort the optional signal to stop listening sooner than the
entry or optional scope ends.

`SystemChanges` offers `system/changes/changed` and the narrower
`system/changes/configChanged`. `ServerConnection` reports
`system/connection/changed` on the **installed server plugin's SDK
connection**, not the browser's online status. Listening for connection
state alone does not initiate traffic. None of these three takes an ID.

For your own occurrences, declare an `event` on your service and call
`owner.emit(name, value)` on the handle from `ctx.provide`. A consumer
only listens. Events are not retained or replayed. For values that
must be correct after a disconnect, use state instead.

## Reading state in React

The app projection returns an observable for a state member. Read the
current snapshot with `useObserve` from `@get-bb/plugin/app`. The snapshot
is `loading`, `ready` with `data`, or `error` with `error`. The server
continues to return a promise for the same read.

The host creates a separate cache for each caller and binding generation.
Only mounted reads are retained. Input objects compare by content, including
all filters and cursors. Overlapping refreshes in one turn are batched by
read key. Reconnection rereads mounted state, not missed events; withdrawal
drops the snapshot and ignores late replies. The projection and React hook
are tested independently of the browser loader and its transport.

### Working only while a state read has observers

A server provider can register one producer per state member during
`apply`. For example, if `list` takes a project ID and filters:

```ts
const tasks = ctx.provide(Tasks, implementation);
tasks.whileObserved("list", (projectId, filters, signal) => {
  const stop = followChanges(projectId, filters, () => {
    if (!signal.aborted) tasks.refresh(`list/${encodeURIComponent(projectId)}`);
  });
  signal.addEventListener("abort", stop, { once: true });
});
```

Arguments are the validated state arguments followed by an abort signal.
Work is shared across observing apps for the exact JSON arguments (16 KiB
limit) in that generation. Different pages are different reads. Do not
keep caller-specific data here. The signal ends when the last observation
leaves or the provider retires. Stop underlying work even if the callback
has already returned. Snapshot calls alone do not start work. Acquisition
does not invoke `refresh`. Reconnect can acquire a new producer and reread
state; never use a producer to submit a command.

## Machine providers

A worker uses `@get-bb/plugin/host`. Define a public service in a shared
module with `{ on: "host" }` and provide it in `host.ts`:

```ts
import { definePlugin } from "@get-bb/plugin/host";
import { Awake } from "./api.js";
import { manageSleep } from "./sleep.js";

export default definePlugin({
  provides: [Awake],
  apply(ctx) {
    const sleep = manageSleep();
    ctx.effect(() => () => sleep.stop());
    ctx.provide(Awake, {
      setEnabled({ enabled }) {
        return sleep.setEnabled(enabled, this.signal);
      },
    });
  },
});
```

A worker can offer methods, state reads and declared events. It cannot
offer local operations, accept user calls, or import arbitrary services
and settings. Setup is synchronous. The first
validated call checks the worker's declarations against the built manifest
before setup. Supply the same data-only `serviceManifest` when calling
`buildPluginHost`. Each worker generation has its own `ctx.pluginId`
(the installed owner), `ctx.signal` and effect cleanups. A method sees
its own caller as `this.pluginId` and its own cancellation as `this.signal`.
Use `this.retainWorker()` inside the invocation for resources that must
survive idle eviction. Dispose the returned lease when the resource stops;
the worker releases outstanding leases on orderly shutdown. A process
crash cannot guarantee cleanup. Never replay an interrupted command just
because a replacement worker started.

### Calling an installed worker

Inject the machine contract in the server definition, including when
the worker ships in the same package. A package with a prebuilt server
definition and a worker can publish both in one graph transaction. The
worker's offer, not an online session, satisfies a dependency.

```ts
await ctx.keepAwakeMachine.setEnabled(
  hostId,
  { enabled },
  {
    signal,
    timeoutMs: 10_000,
  },
);
```

Pass the host ID first, then the member's ID and input if declared. The
last options object is optional. Use a positive whole timeout in
milliseconds up to 30 minutes. A call can start only from a committed
scope. The selected worker gets the installed caller ID; the authenticated
user cannot invoke a machine operation directly.

A missing declaration leaves the server waiting. A disconnected machine
does not suspend the server. Operational failures include `hostId` and a
`code` of `offline`, `timeout`, `worker_exit` or `failed` (including older
daemons without a specific failure code). Cancellation rejects with the
abort reason. Neither a write nor a read is retried. On reconnect, make
a fresh read before deciding what work is still needed.

### Worker paths, watches and progress

Paths require an explicit, worker-only `inject: [WorkerPaths]` from
`@get-bb/plugin/host`. Include that same import in the worker build
manifest. It is **not** a server dependency or an offer to other plugins.
`ctx.storagePaths.data()` survives restart for the same installed
owner on that machine. `ctx.storagePaths.temp()` is process-local.
Neither path belongs to the calling server plugin. Don't return paths
to callers when only a result or ID is needed.

A worker may declare `progress: event(v.strictObject({ job: v.string() }))`
alongside its methods. Use the returned provider handle to emit; the
host wraps the payload with the authenticated machine ID. For example,
with a `Reports.start` method returning a boolean:

```ts
const activeWatches = new Set<WorkerLease>();
const reports = ctx.provide(Reports, {
  async start() {
    const watch = await this.watch(
      { rootPath: ctx.storagePaths.data(), ignoredPaths: ["out"] },
      async (change) => {
        await reports.emit("progress", { job: change.kind });
      },
    );
    activeWatches.add(watch);
    return true;
  },
});
```

Import the type `WorkerLease` from `@get-bb/plugin/host`. Call `await watch.dispose()` when
finished and remove the handle from the set. A watch keeps the worker
alive. Start it during a live invocation: cancellation while starting
releases the pending watch. After registration the watch can outlive
the call, but not the worker. Handle `changed`, `rescan-required` and
`watch-error` explicitly; an event is not a durable copy of file state.

The injecting server listens with
`ctx.on("reports/machine/progress", ({ hostId, payload }) => …)`.
Only the selected worker can produce that service's events. The service
contract checks payloads at emission and receipt. The reserved `exited`
notification is always runtime-owned. There is no signal replay on
reconnect. See the [worker](../../tests/integration/fixtures/machine-service/host.ts)
and [server](../../tests/integration/fixtures/machine-service/server.ts)
for a runnable example.

### Host roster and unexpected exit

Import `Hosts` and `workerExited` from `@get-bb/plugin/hosts`. The former
is a server service: inject `Hosts` to read `await ctx.hosts.list()` for
public host IDs, names and connection status. `ctx.on("hosts/changed", fn)`
receives `{ hostId, type }`. Types are `connected`, `disconnected` and
`updated`; treat them as reasons to refresh the roster, not as a durable
connection log.

`Hosts` 1.1 also provides `await ctx.hosts.lifecycle()` to distinguish
an active machine from one in transition even if both are connected.
Each row has `id`, `status` and `lifecycle.phase`. Check for `connected`
**and** `active` before requesting capacity. The original `list` shape
is unchanged.

To notice an unexpected worker exit, put `exited: workerExited` alongside
the methods in the machine contract. The server subscribes to
`ctx.on("keep-awake/machine/exited", ({ hostId }) => …)` after injecting
that service. Do not implement `exited` in the worker. The runtime checks
the worker generation and selected provider before dispatch. Graceful
replacement or a different worker stopping is not an exit signal for
this binding.

Keep desired state on the server. `StorageKv` from `@get-bb/plugin/storage`
provides the existing plugin-specific KV store as `ctx.storageKv`. Reads
return untrusted data; validate before using it. Mutations require a
committed plugin. Injecting storage grants no database handle.

### Keeping a local SQLite store

`Storage` and `StorageKv` from `@get-bb/plugin/storage` are separate
grants. Inject `Storage` on a server and call `sqlite` once in `apply`:

```ts
const db = ctx.storage.sqlite([
  "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)",
]);
ctx.effect(() => {
  const add = db.prepare("INSERT INTO notes VALUES (?, ?)");
  const save = db.transaction(() => add.run("intro", "Introduction"));
  return subscribe(save);
});
```

Here `subscribe` is an application function that returns its unsubscribe
callback. A prepared statement has `run`, `get` and `all`. A transaction
returns a synchronous function; calling it with an async body fails.
Statements and transactions can run only in the committed generation.
They cannot be used in draft code or after withdrawal, including from
an old cleanup callback. Keep recovery in the new worker's startup path.

The host uses the installed plugin's existing `data.db` and the same
migration history as V1. Append migration strings without changing any
earlier text. Keep each change compatible with rollback: the graph does
not provide a single transaction across multiple plugin files. This
interface is not a native connection and does not expose the core store.

## AI services

A server can inject `AiServices` from `@get-bb/plugin/ai-services`.
`await ctx.aiServices.list()` returns readiness, rank and current task
selections. `ctx.aiServices.available("voice")` reads cached readiness
synchronously; an unknown status is not ready. `select({ task, selection })`
changes the same per-task setting as bb. It does not choose a new registry.

```ts
const result = await ctx.aiServices.complete({
  task: "thread-title",
  prompt,
  timeoutMs: 8000,
  signal,
});
if (result.ok) return result.value;
ctx.log.warn(result.message);
```

Use `transcribe({ file, prompt, signal })` for voice. The execution methods
are local to the server and accept an optional deadline and signal. A
successful result identifies the model by plugin ID and service ID, not
by a live callback. Only committed plugins can change settings or run a
model. Don't send a prompt again on transport failure.

## Dispatch and capacity

`@get-bb/plugin/threads` exports the first, deliberately limited `Threads`
contract for server entries. Inject it to read `ctx.threads.listRunning()`,
answer `ctx.on("threads/beforeDispatch", …)` and schedule queue work with
`ctx.threads.recheckQueue()`. The running rows include intended host IDs for
work that is starting. The hook receives the attempt kind, thread ID and
status, and the host ID and name if known. It does not receive prompt text.

The server asks the existing dispatch checkpoint to evaluate the listener
alongside V1 and preview handlers. Return `{ action: "proceed" }`,
`{ action: "wait", reason }` (optionally with `recheckAt`), or
`{ action: "reject", message }`. Waits share a single queued message.
Rejection stops the pass. Invalid answers fail the attempt.

Register for `threads/idle`, `threads/failed`, `threads/archived` or
`threads/deleted` when those events can free capacity. Each carries a
`threadId`. Recheck when a relevant setting changes, too. The method
schedules a drain rather than waiting for dispatch while holding its lock.
It is not available during preparation. Core still controls requeue pacing.

The [Concurrency Limit pilot](../plugin-pilots/concurrency/server.ts) uses
this checkpoint with the same policy as the preview. Its host reads
available parallelism without retaining a worker. It does not replace
the shipped plugin.

### When a decision needs the message itself

Use `MessagePolicy` from `@get-bb/plugin/dispatch` only when the
capacity projection is insufficient. This grant includes **all prompt
blocks**, execution choices and sources, placement, sender and origin,
and each queued row. It does not grant send, stop or thread deletion.
It uses the same checkpoint and answers as the capacity policy.

```ts
ctx.on("threads/dispatch/beforeDispatch", ({ submission, queuedMessages }) => {
  const data = submission?.data;
  const fresh =
    submission?.pluginId === ctx.pluginId &&
    data !== null &&
    typeof data === "object" &&
    "kind" in data &&
    data.kind === "draft";
  const hold = queuedMessages[0]?.waitingOn;
  return fresh || (hold?.kind === "plugin" && hold.pluginId === ctx.pluginId)
    ? { action: "wait", reason: "Draft" }
    : { action: "proceed" };
});
```

Treat `submission.data` as unknown. It is available only on the inline
attempt. Use the queued wait and row identity on reevaluation. Members
of a group may have different authors. `ctx.threadsDispatch.recheckQueue()`
schedules the same paced drain; it does not send a message or bypass
other listeners. If a plugin is replaced during evaluation the attempt
fails closed. The host does not rerun the send against its replacement.

### Failed turns and retries

Threads 1.1 adds `threads/turnFailed`. Unlike `threads/failed`, this
reports a failed **request** and its attempt number. It includes just
the error category, HTTP status and rate-limit facts needed to make a
decision. It does not include the prompt or identify the originating
plugin. This is a notification, not a stream to replay after reconnect.

When a policy decides to retry, name the observed request:

```ts
const result = await ctx.threads.retry(failure.threadId, {
  turnRequestId: failure.requestId,
  sendAt,
  reason: "Rate limited",
});
```

Omit `sendAt` to try now. A positive result describes the original turn
and attempt, with `delivery` set to `sent` or `queued`. Only a queued
result includes `queuedMessageId`. Never repeat a refused call or record
a successful retry before it resolves.

Use `queuedRetries(threadId)` for one thread or `listQueuedRetries()`
for the workspace. Each row includes `threadId`, `id`, `sendAt` and
`reason`. The queue operations `cancelQueued(threadId, id)` and
`sendQueued(threadId, id)` also accept ordinary queued message IDs.
Send uses auto mode and can still return `{ delivery: "queued" }`.
These operations require a committed plugin with a live server entry;
they do not run as owner commands.

Threads 1.2 adds `lifecycle(threadId)` and `latestRequest(threadId)`
for point-in-time decisions. The first returns status, `archivedAt` and
`deletedAt`, or `null` when the thread is missing. The second returns
`requestId` and an optional `retryOfRequestId` for the last requested
turn, or `null` for no requests. No message text, metadata or execution
options are returned. The [Workflows policy](../../plugins/workflows/src/handoff-policy.ts)
checks lifecycle before the optional decision, then the queue before
the most recent request. Do not infer pending work from a past event.

Threads 1.5 adds `latestRequestModel(threadId, { requestId })`. Read the
recorded model only if that request is still the latest one. A missing,
malformed or superseded request returns `null`. Never substitute the
thread's current default model when interpreting a failed turn.

### Questions, decisions and forms

Import `InteractionForms` or `Interactions` from `@get-bb/plugin/interactions`.
They are different server grants. A plugin that asks for input does not
need the authority to answer questions. For example, with `InteractionForms`
in `inject`, inside a running operation:

```ts
const result = await ctx.interactionsForms.request(
  threadId,
  {
    rendererId: "pick",
    title: "Pick a label",
    payload: { labels: ["Issue", "Proposal"] },
    describeSubmission: () => ({ title: "Label selected" }),
  },
  signal,
);
if (result.outcome === "submitted") return result.value;
```

Provide the matching renderer on the app side. The server scopes the
renderer to the requesting plugin. Choose the persisted description,
not the raw answer. Check `outcome` for cancellation and respect the
caller lifetime: a revoked service cannot return a late result. Leaving
an injected child scope interrupts its form even if the plugin stays
loaded. Payloads and answers are JSON, up to 64 KiB each.

`Interactions` exposes `list(threadId)`, `get(threadId, interactionId)`
and three different commands. Use `resolve(threadId, interactionId, resolution)`
for a provider question or decision, `respond(threadId, interactionId, value)`
for a form or an extension request, and `cancel(threadId, interactionId)`
to decline a plugin form. A provider answer can still be `resolving` until
the provider acknowledges it. The server checks available choices and
permissions. Do not infer approval from a successful read.

### Render a form in the app

Inject `InteractionView` from `@get-bb/plugin/interaction-view` in the
matching app. Rendering a form gives its component actions for **that
request only**, not the server's `Interactions` service.

```tsx
import { definePlugin } from "@get-bb/plugin/app";
import {
  InteractionView,
  type FormProps,
} from "@get-bb/plugin/interaction-view";

function Pick({ interaction, submit, cancel }: FormProps) {
  return (
    <>
      <p>{interaction.title}</p>
      <button
        type="button"
        onClick={() => void submit({ label: "Issue" }).catch(() => {})}
      >
        Issue
      </button>
      <button type="button" onClick={() => void cancel().catch(() => {})}>
        Cancel
      </button>
    </>
  );
}

export default definePlugin({
  inject: [InteractionView],
  apply(ctx) {
    ctx.interactionsView.form.add({ id: "pick", component: Pick });
  },
});
```

Keep the renderer ID local to the plugin. A provider request for
`labels/pick` chooses `pick` from `labels`, never a different plugin
with the same local ID. Cancelling a provider request stops its turn,
whereas cancelling a plugin request dismisses the form. The composer
displays host errors and re-enables the controls on failure. Do not
replay a failed answer automatically.

Read `density` and `promptShownAbove` for a compact child card. Use
`shortcuts` (keys `"0"`, `"1"`, …) and `actionShortcuts` for the user's
bindings, not hardcoded keys. Subscribe with `useEffect`, returning the
cleanup from `onChoice` or `onAction`. Return true from the handler only
for choices or actions you handled. A new handler replaces the previous
one. Removed or replaced forms can no longer answer or intercept keys.

### Server terminal sessions

Inject `Terminals` from `@get-bb/plugin/terminals`. Address one scope
at a time. All creation methods return a session snapshot, not a handle.

| Scope       | List                                | Create                                         |
| ----------- | ----------------------------------- | ---------------------------------------------- |
| Thread      | `listForThread(threadId)`           | `createForThread(threadId, options)`           |
| Environment | `listForEnvironment(environmentId)` | `createForEnvironment(environmentId, options)` |
| Machine     | `listOnHost(hostId, { cwd })`       | `createOnHost(hostId, { ...options, cwd })`    |

Pass `cols` and `rows` in `options`, plus an optional title, start mode
or chosen terminal ID. Only thread creation can select one of that
thread's environments with `environmentId`. Omit the second argument
of `listOnHost` to list the whole host scope. When creating on a host,
provide a folder or `cwd: null` for home.

Use the returned ID with `get(id)`, `rename(id, title)`,
`resize(id, { cols, rows })`, `input(id, { dataBase64 })`,
`output(id, { sinceSeq, tailBytes, limitChunks })`, `restart(id)` and
`close(id, { mode: "if-clean" })`. Reads accept a final optional abort
signal. The output filters are optional. Check the returned status:
`if-clean` leaves a session with user input running. A restart returns
a **different ID** after the replacement opens. Do not retry commands
on a transport error. These calls are local to installed server plugins;
they do not expose a browser socket or grant shell access to the app.

### Reading and editing installed skills

On the server inject `Skills` from `@get-bb/plugin/skills`. After
activation, list by project, then use an installed skill ID:

```ts
const { skills } = await ctx.skills.list(projectId, { environmentId });
const location = { projectId, environmentId };
const note = skills.find((item) => item.name === "notes");
if (note?.manageable) {
  const { files, truncated } = await ctx.skills.files(note.id, location);
  if (truncated || !files.includes("SKILL.md")) return;
  const current = await ctx.skills.read(note.id, {
    ...location,
    path: "SKILL.md",
  });
  await ctx.skills.update(note.id, {
    ...location,
    revision: current.revision,
    content: edit(current.content),
  });
}
```

Pass `environmentId: null` to use the project's default workspace.
Respect `truncated` and `manageable`. A revision conflict requires
a fresh read and reconciliation, not an automatic retry. Remove by
`ctx.skills.remove(id, location)`. The server checks the location and
write policy; knowing a path alone is not a grant.

`SkillRegistry` is a different service from the same import. Inject
it to call `ctx.skillsRegistry.search({ query, page, perPage })` (use
`{}` for defaults), `get(registrySkillId)`, `entries(ids)`,
`detail(skillId, { source })`, `repositoryStars(source)` or
`install(registrySkillId)`. Do not interchange catalog and installed IDs.
Both services accept a final optional abort signal on reads. These are
local server calls, not app or user operations. Cancelling a caller
does not roll back a submitted edit, removal or registry install.

### Offering an environment

Inject `EnvironmentProviders` from `@get-bb/plugin/environment-providers`
and call `ctx.environmentsProviders.register` during activation. Use
`requires` to declare checkout or remote requirements and a Standard
Schema with JSON Schema support for `inputs`. Inputs are persisted,
not secret. The type declarations use the optional Zod 4 peer.

Use `availability` for picker readiness and `validate` for a refusal
before allocation. `locate` can identify an existing path. Keep `create`,
`restore` and `remove` idempotent for the operation's `pathKey`. Only use
`report`, `branchName`, `setup` and `adopt` during their operation. Observe
`signal` for cancellation. Core still controls eligibility, usage checks,
path claims, persisted progress and retries. The new declaration uses
the environment engine's version 2 shape; do not supply `apiVersion`.

Use `compose` with machine and environment provider IDs instead of
operation callbacks to offer a pair. After activation, `recheck()`
invalidates availability and reschedules this plugin's waiting starts;
it does not create a fresh attempt or wait for provisioning to finish.
Machine registration and environment deletion are separate grants.

### Environment lifecycle

Use separate server grants from `@get-bb/plugin/environments`:

- `EnvironmentOptions`: `ctx.environmentsOptions.providers({ projectId, hostId })`
  returns choices. A machine's availability can be null while the host
  checks it. Read again for the result.
- `EnvironmentProvisioning`: `ctx.environmentsProvisioning.create(projectId, { hold: "plugin", provider: { id } })`
  prepares a workspace without a thread. The installed caller owns the
  hold. Disabling that plugin releases it; `hold: "user"` survives.
  Add `wait: true` to wait for setup. Aborting the wait does not undo
  accepted work. Look up the environment before trying again.
- `EnvironmentArchive`: `ctx.environmentsArchive.archiveThreads(environmentId)`
  archives threads and their dependents, even children in other workspaces.
  It returns the IDs actually archived.
- `EnvironmentRemoval`: `ctx.environmentsRemoval.delete(environmentId)`
  and `cleanup(environmentId)` refuse workspaces with live threads.
  Cleanup is for provider-managed paths. Check the returned `progress`,
  not just `ok`. Only request `{ recover: true }` after reviewing failed
  cleanup. The host must still confirm that the workspace is clear.

### Environment files, settings and commits

Import only the needed grants from `@get-bb/plugin/environments`:

- `EnvironmentWorkspace`: `ctx.environmentsWorkspace.paths(environmentId, { includeFiles: true, includeDirectories: false })`
  searches the main folder and extras. Select `folders: "main"` or
  `"extra"` to narrow the search. `folderPath` is null on main-folder
  hits. `repos(environmentId)` lists repositories by resolved Git root.
  Neither call accepts a caller-supplied root. Both require a ready
  environment and accept a final abort signal.
- `EnvironmentEdits`: `ctx.environmentsEdits.update(environmentId, { name, mergeBaseBranch })`
  updates one or both fields. Pass null to clear a field.
- `EnvironmentCommits`: `ctx.environmentsCommits.commit(environmentId)`
  requests a commit of the workspace's pending changes with a generated
  subject. Check the returned `commitSha`. If the response is lost,
  inspect the workspace before deciding whether to submit again.

### Read-only workspace and release information

Inject `ThreadOverview` from `@get-bb/plugin/thread-directory` to read
`ctx.threadsOverview.get(threadId, { projectId }, ctx.signal)`. The two
IDs select independent records. An omitted or missing thread gives null
for the summary, child list and plan. An existing thread without children
has an empty list. Pending steps come from the active turn's head state.
This is not a plugin configuration or health API.

In the same module, `WorkspaceActivity` provides
`ctx.systemActivity.attention(ctx.signal)` and `await ctx.systemActivity.quitPrompt()`.
They return the attention flag and the desktop quit **prompt inputs**
respectively; neither changes read markers or quits the app.

`Releases` from `@get-bb/plugin/releases` provides
`ctx.systemReleases.version({ force: true }, ctx.signal)`, synchronous
`mobileDownloads()` links and asynchronous `mobileReleases()` metadata.
Use the Android result only when non-null. The server matches the
checksum-named asset and size before reporting it; this check neither
downloads an installer nor grants update authority.

### Maintaining the installation

These private, server-local contracts operate on the installation, not a
plugin's own settings. Request only those you need. None are app, host or
user-callable methods. Existing server restrictions still apply.

- From `@get-bb/plugin/releases`, `AppUpdates` reads launcher details
  with `ctx.systemUpdates.check({ force: false }, ctx.signal)`. The result
  can include diagnostic output; do not forward it to end users.
  `UpdateResults` acknowledges a specific result by ID.
- `UpdateSchedule` can **cause a restart** when bb is idle.
  `ctx.systemUpdateSchedule.schedule()` requests an update, `cancel()`
  withdraws a pending request, and `setAuto(enabled)` changes persistent
  automatic update policy. `AppUpgrade` separately provides
  `ctx.systemUpgrade.apply({ confirmInterruptingThreads: false })`.
  A running-thread refusal is not consent. Never infer confirmation or
  automatically resubmit a command after a lost response.
- From `@get-bb/plugin/cli-maintenance`, `CliChecks` reads command
  availability with `ctx.systemCliChecks.command(ctx.signal)` and compares
  built-in skill trees with `skills(hostIds, ctx.signal)`. An omitted
  list selects all eligible machines; an empty list selects none.
- `CliCommand` installs or removes the **bb command on the server**
  without a caller-supplied executable. `CliSkills` installs only the
  server's built-in CLI skills on the specified 1–64 machines. Check each
  result of `ctx.systemCliSkills.install(hostIds)` separately; one machine
  can succeed while another fails.

### Workspace appearance and layout

Use server grants from `@get-bb/plugin/customization`:

- `Themes`: `ctx.systemThemes.get()` reads the active palette.
  `catalog()` includes custom and plugin palettes. `resolve(themeId)`
  previews a palette without applying it.
- `ThemeSelection`: `ctx.systemAppearance.set(themeId)` keeps the current
  favicon. Pass `{ faviconColor: "teal" }` as the second argument to
  replace it. Neither variant accepts CSS.
- `Guide`: `ctx.systemGuide.render("theme")` returns the customization
  chapter synchronously. Omit the chapter for the overview.

Use `Preferences` and `PreferenceEdits` from `@get-bb/plugin/preferences`
for the user's layout, not your own plugin settings. Each key has a
typed value and an independent revision.

```ts
const key = "threadContextCard.pinned";
const { preferences } = await ctx.systemPreferences.list(ctx.signal);
await ctx.systemPreferencesEdits.set(key, {
  expectedRevision: preferences[key].revision,
  value: true,
});
```

A stale write returns 409. Read again before deciding whether to change
the newer value. `reset(key)` restores the default and advances the
revision. For visible sidebar panels, `null` means all and `[]` means none.

### Registering a machine-backed agent provider

Inject `HostProviders` from `@get-bb/plugin/providers` and call
`ctx.providersHost.register(declaration)` during activation. The plugin
still needs a `bb.host` entry implementing the existing provider bridge.
This grant supplies a registry entry, not bridge calls or directory access.

Use `HostProvider` for capabilities, cold models, maintenance and picker
metadata. Use plain `bridgeOptions`, `visibility` and option `icon`
fields. The host validates plugin-owned icons, IDs, models and schemas.
An optional `deriveProviderOptions` receives the command's thread and
project IDs, execution settings and the current service settings. Return
bounded plain JSON; these options are stored and sent to the machine.

A conflicting ID rejects activation. The returned `dispose()` withdraws
only that declaration. Register replacements in a new activation, not
from a delayed callback. Server placement is not part of this grant.

### Registering an in-process agent provider

Use `ServerProviders` from `@get-bb/plugin/server-providers` instead of
`HostProviders`. Install the optional Zod 4 peer for the bridge types.
This subpath uses the same delta, interaction and tool payloads as the
server engine. It needs neither React nor the V1 SDK in the consumer.

Call `ctx.providersServer.register({ ...metadata, bridge })` during
activation. The `ServerBridgeFactory` runs synchronously while staging;
return a `ServerBridge` with `threadStart`, `threadResume`, `turnStart`
and `threadStop`. Use `turnSteer` for mid-turn input, `listModels` for
live options, `recoverThreads` for restart reconciliation and
`backgroundScriptStop` for targeted stops. No host entry, environment
passthrough or native discovery roots are granted.

Do not call the supplied `ServerBridgeHost` from the factory. It is
connected only after the draft succeeds. Put cleanup in `dispose`, even
for a bridge that never goes live. Withdrawal revokes callbacks and
pending results; it cannot undo an operation already received.

### Contributing provider process settings

`ProviderEnvironment` and `ProviderEnvironmentHealth` from
`@get-bb/plugin/providers` are separate server grants. Register for
one provider ID at a time, once per hook and ID. There's no wildcard.

```ts
ctx.on(
  "providers/environment/entries",
  ({ threadId }) =>
    threadId
      ? [{ name: "DEMO_MODE", value: "local", reason: "Use local examples" }]
      : [],
  { id: "demo" },
);
```

The input contains `id` (provider), `hostId`, `threadId` and `projectId`.
The last two are null for a host-only query. Return up to 32 unique
names, with string or `{ serverPath }` values. The first plugin to
contribute a given name wins. Values are not recorded by default.
Never set `recordValue` for sensitive values.

The `providers/environment-health/check` hook gets only `id` and
`hostId`, with the same required ID filter. Return `null` or a label
and status message when your contribution can supply readiness.
Only a plugin with a live entries listener for this provider is
eligible. This hook cannot override a provider's own ready result.
Neither grant includes reading another plugin's entries or registering
a provider.

### Provider readiness and quota windows

`ProviderReadiness` and `ProviderUsage` from `@get-bb/plugin/providers`
are independent local reads. For example:

```ts
const { providers } = await ctx.providersReadiness.states(
  providerId,
  { environmentId },
  ctx.signal,
);
const usage = await ctx.providersUsage.limits(
  providerId,
  { hostId },
  ctx.signal,
);
const result = usage[providerId];
if (result?.status === "ok") return result.windows;
```

For readiness, pass a host or an environment, not both. Use an undefined
provider ID for a collection. An explicit `refresh: true` requests new
usage. The results omit account and plan fields, sign-in instructions,
internal setup data and raw quota errors. Readiness messages are still
provider-supplied text. No account management or installation is implied.

### Keyboard overrides

`Keyboard` from `@get-bb/plugin/customization` exposes
`ctx.systemKeyboard.layout(ctx.signal)`: effective shortcuts, defaults
and overrides only. `KeyboardEdits` provides
`ctx.systemKeyboardEdits.replace(overrides)`. Supply the complete list.
Use a null shortcut to unbind a command on a platform, or an empty list
to clear all overrides. Duplicate command/platform pairs are rejected.
A saved override for an absent plugin does not register the command.

### Storage files and server addresses

Request `StorageFiles` from `@get-bb/plugin/storage` for
`ctx.storageFiles.directory()`. Use it from an effect or a handler,
not while preparing the plugin. It creates the caller's own persistent
files directory if needed and takes no plugin ID. It is not a filesystem
sandbox: retiring a service blocks later calls but cannot revoke a path
string or an open file descriptor.

Inject `ServerUrls` from `@get-bb/plugin/server` for live
`ctx.systemUrls.app()` (possibly null) and `ctx.systemUrls.loopback()`
(throws until the server is listening). No grant here includes the
server's root directory or transport metadata.

### Provider directory and model picker

Use `@get-bb/plugin/providers`. The existing `Providers` contract used
by Workflows still returns its narrow projection. For full records:

- `ProviderDirectory`: `ctx.providersDirectory.list({ hostId, capability: "usage" })`
  lists providers for a host. An environment ID can replace the host ID.
  `catalog()` also includes disabled entries; neither method enables them.
- `ProviderPicker`: `ctx.providersPicker.models(providerId, { projectId, selectedModel })`
  returns the roster, permission ceiling, regular and selected-only models
  and any model load error. A project uses its default host unless supplied
  explicitly. An environment replaces both selectors. Omit the provider ID
  for the server's default lookup. Pass a signal last to cancel a read.

### Offering a machine

Import `MachineProviders` from `@get-bb/plugin/machine-providers` and
call `ctx.machinesProviders.register` during activation. Inputs use
Standard Schema with JSON Schema export. Supply `create`, `remove` and
`reconcileCleanup`. For power control implement `suspend` and `resume`
together. Support retries by the same durable key and check `signal`
when work may be canceled. Checkpoint only non-secret resource data.
Progress and checkpoint callbacks expire with the operation.

For a machine that needs to connect to bb, inject `MachineBootstrap`
separately. Inside `create(operation)`, await
`ctx.machinesBootstrap.connect(operation, executor)`. Pass the **original**
operation, not a copy or key. This call can run once per create invocation.
The runtime supplies the key, progress reporter and cancellation lifetime.
Do not reuse a completed or uncertain handoff. Neither contract grants
access to other providers' resources or a machine-management client.

### Machine lifecycle

Server contracts from `@get-bb/plugin/machines`:

- `MachineOptions` lists providers via `ctx.hostsOptions.providers()`.
- `MachineProvisioning`: `ctx.hostsProvisioning.create(providerId, { inputs, key, ownerThreadId })`
  waits for activation unless you set `wait: false`. Reuse the same key for
  the same live launch. The owner is optional. Aborting the wait does not
  remove an accepted machine.
- `MachinePower`: `ctx.hostsPower.suspend(hostId)`, `resume(hostId)` and
  `reconcile(hostId)` return the current phase, not a promise that the
  transition is finished. Reconciliation rechecks a suspended machine.
- `MachineUpdates`: `ctx.hostsUpdates.retry(hostId)` requests an update
  retry for an older daemon. No enrollment or reconnect commands.
- `MachineRemoval`: `ctx.hostsRemoval.delete(hostId)` requests deletion;
  `retryCleanup(hostId)` retries failed teardown. Check progress and
  warnings. Forced removal after failed cleanup is destructive and needs
  a separate `MachineForceRemoval` grant: `ctx.hostsForce.forceRemove(hostId)`.

### Provider tools on a machine

Import server grants from `@get-bb/plugin/host-tools`. The status reader
and job follower cannot install software.

- `ProviderTools`: `ctx.hostsTools.status(hostId, { refresh: true })`
  asks for current versions and the provider's supported action.
- `ToolInstaller`: `ctx.hostsInstaller.start(hostId, { provider, actionKind: "update" })`
  returns a job. Use `install` instead to wait for the event list. The
  action is `"install"` or `"update"`, never a caller-supplied command.
- `ToolJobs`: use `ctx.hostsJobs.list(hostId)` or `get(hostId, jobId)`.
  `wait(hostId, jobId, { onJob }, signal)` calls a synchronous observer
  with each snapshot. Stopping a wait does not stop the accepted job.
  Check `state` and, for a completed job, its events for the result.

### Host folders and labels

These server grants from `@get-bb/plugin/hosts` are independent of the
`Hosts` roster. Pass the target machine ID first.

- `HostWorkspace`: `ctx.hostsWorkspace.directory(hostId, { path })` lists
  files and directories. `pathsExist(hostId, paths)` checks 1–200 paths.
  `discoverRepos(hostId)` matches recently active repositories to projects
  on that machine. `cloneDefaultPath(hostId, projectId)` suggests a path
  without cloning anything.
- `HostPicker`: `ctx.hostsPicker.pickFolder(hostId, { clientHostId })` asks
  for a native folder choice. Pass the browser helper's machine ID. A
  different machine returns 409; cancellation returns `{ path: null }`.
- `HostLabels`: `ctx.hostsLabels.update(hostId, { name })` can also set or
  clear `kindOverride` and `notifyWhenOffline`. It cannot set permission
  ceilings or control the machine lifecycle.

### Machine and environment details

`@get-bb/plugin/locations` exports three independent server read services:

- `HostDirectory`: `ctx.hostsDirectory.get(hostId, { includeRemoved: true })`
  can name a removed host. It is disconnected and has no storage path.
  `list({ ownerThreadId, includeCreating: true })` includes machines
  still being provisioned. This does not grant enrollment or host actions.
- `EnvironmentDirectory`: `ctx.environmentsDirectory.get(environmentId)`
  includes provider selection and lifecycle. Filter pages with
  `list({ projectId, heldBy: "user", limit: 20 })`. Destroyed workspaces
  require `status: "destroyed"`. A holder can also be `plugin:<id>` or
  `thread:<id>`.
- `ThreadLocation`: `ctx.threadsLocation.get(threadId, ["environment", "host"])`
  returns a thread with the requested records. An absent workspace is
  null; for a removed host, the name can remain even when the host is null.
  Use `ThreadDirectory.get` when you do not need these expansions.

### Thread lists, search and markers

Choose the server grants you need from `@get-bb/plugin/thread-directory`.

- `ThreadDirectory`: `ctx.threadsDirectory.get(threadId)` returns a
  snapshot without expanded host or environment records. Use
  `list({ projectId, archived: false, limit, offset })` for rows with
  activity and workspace summaries. `threadIds` accepts up to 200 IDs;
  an empty array matches none. `mentions(threadIds)` resolves labels
  for up to 32 IDs. `count({ groupBy: "host" })` excludes hidden and
  archived threads by default. Use `parentThreadId: "none"` in counts
  for roots only. `running()` includes hidden threads using capacity.
- This same grant reads projects **with threads** via
  `projects({ includePersonal: true })`. For metadata only use
  `Projects` instead. `sidebar()` returns the full sidebar.
  `sidebar({ view: "compact", attention: "ids", limit: 20 })` returns
  pinned trees plus the first page of roots. Pass its non-null
  `page.nextCursor` to `page({ cursor })`. Section pages use their own
  cursor. A page can contain more threads than its root limit.
- `ThreadSearch`: `ctx.threadsSearch.search({ query, limitPerGroup: 5 })`
  can expose matching message text, not just titles. Inspect `active`
  and `archived` separately. Directory and search reads accept a
  final abort signal.
- `ThreadMarkers`: use `ctx.threadsMarkers.markRead(threadId)`,
  `markUnread(threadId)`, `pin(threadId)` and `unpin(threadId)`.
  `reorderPinned(threadId, { previousThreadId, nextThreadId })` uses null
  for an edge. Refresh the pinned rows on a conflict.

### Changing a thread

Import these local server grants from `@get-bb/plugin/thread-actions`.
Each uses the thread ID first.

- `ThreadTitles`: `ctx.threadsTitles.regenerate(threadId)` requests a
  title from the configured AI service and returns the thread. There is
  no prompt or title override. The existing title stays in place if
  generation fails or is turned off. A manual rename needs `ThreadEdits`.
- `ThreadEdits`: `ctx.threadsEdits.update(threadId, { title, sectionId })`
  returns the thread. Supply only the fields you want to change.
  Parent, notification policy, visibility, model, reasoning level and
  session options are also editable. Provider validation still applies.
- `ThreadArchive`: `ctx.threadsArchive.archive(threadId)` includes dependent
  threads and returns `archivedThreadIds`, not just the target.
  `unarchive(threadId)` restores one thread. Restore its lifecycle
  owner first.
- `ThreadDeletion`: `ctx.threadsDeletion.delete(threadId, { childThreadsConfirmed: false })`
  refuses if child confirmation is required. Never retry with `true`
  automatically. Use `ThreadTree` for a read-only preview of the cascade
  and obtain confirmation first.
- `ThreadControls`: `ctx.threadsControls.stop(threadId)` includes the
  resulting status. `compact(threadId)` reports `progress: "in-progress"`
  on acceptance. `cancelPlan(threadId)`, `clearGoal(threadId)` and
  `clearContext(threadId)` are separate requests. A rejected plan
  cancellation does not authorize stopping the thread.

### Opening panes, saving tabs and listing storage

These three server services from `@get-bb/plugin/thread-panels` have
different effects.

- `ThreadNavigation` sends a signal to **currently connected clients**.
  `ctx.threadsNavigation.open(threadId, { file: null, split: "right" })`
  opens a thread. For a file, pass `{ source, path, lineNumber }` in
  `file` with a positive line or null. Use relative paths for `workspace`
  and `thread-storage`, absolute paths for `host`.
  `pane(threadId, "maximize")` addresses the same clients. `delivered`
  counts recipients, not successful renders. Neither operation saves tabs.
- `ThreadTabs` persists the tab list. Read `ctx.threadsTabs.get(threadId)`
  before `update(threadId, { expectedRevision, tabs })`. A stale write
  fails with 409. Read the current revision and reconcile, rather than
  replaying the replacement.
- `ThreadStorage` returns the host and root with
  `ctx.threadsStorage.location(threadId)`. `files(threadId, { query, limit })`
  lists file names. `paths(threadId, { includeFiles, includeDirectories })`
  also supports `query` and `limit`. Check `truncated`. The server chooses
  the root; this grant does not read file contents.

Reads accept an optional final abort signal.

### Work environments and background tasks

Use `@get-bb/plugin/thread-work` on the server after activation.

- `ThreadEnvironments`: `ctx.threadsEnvironments.list(threadId)` returns
  work links, not the environment in which the thread runs. Use
  `attach(threadId, environmentId)` and `detach(threadId, environmentId)`
  for one link. Reattaching preserves its original `made` or `attached`
  origin. A plugin-held environment cannot be attached.
- `ThreadRestoration`: `ctx.threadsRestoration.restoreEnvironment(threadId)`
  asks the original provider to replace a destroyed workspace. A
  `starting` response still names the **old** environment. Read the thread
  again after provisioning settles. Restoration does not submit a turn.
- `ThreadBackgroundTasks`: `ctx.threadsBackgroundTasks.list(threadId)`
  returns running items for that thread, not supervised plugin jobs.
  Check `stoppable`. `stop(threadId, itemId)` addresses just that item.
  `progress: "in-progress"` does not mean the item has finished.

Both lists accept a final abort signal.

### Reading a timeline

`@get-bb/plugin/thread-timeline` has two server contracts. Inject
`ThreadHead` for `ctx.threadsHead.current(threadId)` to read the latest
to-dos, prompt mode, usage, provider commands, model fallback, session
options and extension states without loading a transcript.

Use `ThreadTimeline` for conversation, work, system and collapsed turn
rows. `ctx.threadsTimeline.page(threadId, options)` starts at the latest
page. For an older page, pass the entire `timelinePage.olderCursor` as
`options.before`. Stop at null. It is not an arbitrary sequence number.

- `changes(threadId, page.tag, options)` can return a delta or a new full
  page. Keep the options unchanged and only apply a delta to the page
  whose tag equals `delta.afterTag`. Replace the window on a full page.
- For a collapsed turn, pass its `turnId`, `sourceSeqStart` and
  `sourceSeqEnd` to `details(threadId, { turnId, sourceSeqStart, sourceSeqEnd })`.
  To continue within that turn, use the returned `olderCursor` as
  `beforeCursor`. This cursor is a string, not a page anchor.
- Each method accepts an optional final abort signal.

### Reading a conversation

Choose the narrowest local server service from `@get-bb/plugin/thread-events`:

- `ThreadSummary`: `ctx.threadsSummary.context(threadId)` returns the
  recorded usage or `{ usage: null }`. `outline(threadId, { role: "user" })`
  reads visible previews with their message sequences.
- `ThreadMessages`: `ctx.threadsMessages.message(threadId, seq, { before: 2, after: 1 })`
  reads one visible message and up to 20 neighbors on either side, in
  conversation order. Use `messageSeq` from the outline, not a list index.
- `ThreadEvents`: `ctx.threadsEvents.list(threadId, { afterSeq, types: ["item/completed"], limit: 50 })`
  reads stored events (up to 100 per page). These can include content
  not shown in the conversation. Validate the event-specific data before
  using it. `next(threadId, { type, afterSeq, waitMs }, signal)` returns
  a matching event or null on timeout. Omit `afterSeq` to consider existing
  matches. This is a history query, not an event subscription.
- `ctx.threadsEvents.wait(threadId, { status: "idle", timeoutMs }, signal)`
  follows status changes, including a scheduled retry. A terminal failure
  without a retry makes idle unreachable. Alternatively provide `event`
  instead of `status`. Unlike `next`, a timeout rejects.

### Creating or forking a thread

Inject `ThreadCreation` from `@get-bb/plugin/thread-creation` on the server.
Use `ctx.threadsCreation.spawn(projectId, { environment, input })` with
structured prompt parts. Pass `{ type: "project-default" }` for the
project's placement or `{ type: "reuse", environmentId }` for an existing
workspace. The result is the new thread, which can still be pending if
the first message is scheduled.

`ctx.threadsCreation.fork(sourceThreadId, { sourceSeqEnd, title })`
branches from a conversation, not a hierarchy parent. Omit the options
to fork at the current point. A requested environment must be on the
source host. Both operations attribute the request and optional
`pluginMetadata` to the installed plugin. Do not supply an origin or
delegate caller identity.

### Sending, retrying and editing a turn

`@get-bb/plugin/thread-delivery` exports two local server services.

- `ThreadDelivery`: `ctx.threadsDelivery.defaults(threadId, signal?)`
  returns the resolved execution options, including source and service tier,
  or null. `send(threadId, { input, mode })` takes structured prompt parts.
  For `delivery: "sent"` check `messageSequence` (which may be null);
  for `"queued"` inspect `queuedMessage`. A lost response does not mean
  nothing was sent. Do not repeat the send automatically.
- `ctx.threadsDelivery.retry(threadId, { turnRequestId, sendAt, reason })`
  retries by reference. Pass the failed request ID to guard against a
  different failure. Omitting the options targets the current failure.
  A queued result includes the row ID, deadline and wait reason.
- `ThreadRewrites`: `ctx.threadsRewrites.edit(threadId, { operationId, expectedRequestSequence, input })`
  can replace a turn **and remove later conversation history**. This
  is different from editing an unsent row. Use a unique operation ID
  and keep the same ID and payload if reconciling a lost edit receipt.
  A different replacement with that ID conflicts.

### Working with queued messages

`@get-bb/plugin/queue` exports two local server grants. Neither changes
the retry pilot's filtered methods on `Threads`.

- `WorkspaceQueue`: `ctx.threadsQueue.list()` reads pending rows across
  the workspace, including their content. Pass `{ threadId }`,
  `{ waitHolder: "plugin:limiter" }` or both to narrow it. The grant
  has no commands.
- `QueuedMessages`: `ctx.threadsQueuedMessages.list(threadId)` reads that
  thread's queue. `create(threadId, { input })` queues structured prompt
  parts. An idle thread with an existing session may dispatch right away.
  Check `editable` before editing. Use `holdForEdit(threadId, messageId)`
  for a temporary edit lease. It returns `leaseMs`. Release a cancelled
  edit with `releaseEditHold(threadId, messageId)`. A schedule-only
  change does not release the lease.

`update(threadId, messageId, { expectedUpdatedAt, input, sendAt })`
requires the observed revision and at least one change. Omit `sendAt`
to keep it, or pass null to clear the scheduled time. Re-read after
a conflict. `reorder(threadId, messageId, position)` takes
`previousQueuedMessageId` and `nextQueuedMessageId` (null at either
edge) and an optional `groupBoundaryQueuedMessageId`. Set a group with
`setGroupBoundary(threadId, { expectedGroupedPrefixQueuedMessageIds, groupBoundaryQueuedMessageId })`.

`send(threadId, messageId, "auto")` and `send(threadId, messageId, "steer")`
return a delivery receipt. `delivery: "queued"` means the row is **still
queued**. Inspect `queuedMessage.waitingOn`; do not resubmit. Use
`delete(threadId, messageId)` to discard a row. Reads take an optional
final abort signal. A read cancellation is not a command rollback.

### Thread relationships and metadata

Inject `ThreadTree` from `@get-bb/plugin/thread-tree` to inspect
relationships without the ability to archive or delete threads.
`ctx.threadsTree.ancestors(ids)` returns parents up to the root.
`descendants(ids, { includeArchived, includeHidden })` follows parent
links, children first. Omit the filter for live visible descendants.
`cascade(ids, "archive")` or `cascade(ids, "delete")` previews the
other visible threads affected, including lifecycle dependents that
are not children. Archive excludes already archived threads. Use
`childSummary(threadId)` for counts. Batch requests take 1–200 IDs;
match entries by `threadId`, not by array position.

`ThreadMetadata` from the same import is scoped to the calling plugin.
Use `ctx.threadsMetadata.get(threadId)` for a single live thread or
`list(ids)` to find stored entries, including archived and soft-deleted
threads. `patch(threadId, { set, remove })` sets or removes top-level
keys. Supply only plain JSON. Do not repeat keys in `remove` or include
the same key in `set`. The merged namespace cannot exceed 256 KiB.
The host rejects a merged overflow with 413 without applying the patch.

All these operations accept a final optional abort signal. Cancellation
cannot reverse a submitted patch. There is no namespace override. Keep
explicit cross-plugin metadata callers on V1 pending review.

### Prompt history and sections

Use separate server grants from `@get-bb/plugin/history`. None are
included in `Threads`. Treat prompts and attachments as private content.

- `RecentPrompts` provides `ctx.threadsPrompts.forProject(projectId)` and
  `forThread(threadId)`. Both accept an optional `{ limit }` (up to 50).
  These are the visible, recent entries for a specific ID. Thread history
  includes pending queued prompts; project history only includes prompts
  recorded at project scope.
- `PromptHistory` provides a workspace-wide page of accepted prompts.
  Use `ctx.threadsPromptHistory.list({ limit, cursor })` (default 100,
  max 1,000). Omit `cursor` to start; stop when `nextCursor` is null.
  Each entry includes its project, thread, scope and structured input.
  Keep mention ranges and source project or host fields on attachments.
- `ThreadSections` provides `ctx.threadsSections.list()`, `create(name)`,
  `rename(sectionId, name)` and `delete(sectionId)`. A rename preserves
  thread assignments. Deleting a section detaches the threads and returns
  `updatedThreadCount`. It does not delete those threads.

Reads accept a final optional abort signal. Pass `undefined` for a skipped
filter before a signal.

### Projects and checkouts

Import the grants you need from `@get-bb/plugin/projects`. Call them on
the server after activation.

- `Projects`: `ctx.projects.get(projectId)` and `list({ includePersonal: true })`
  return project metadata and sources, not threads or environment variables.
  Omit the list filter for standard projects. Both reads accept a final
  abort signal.
- `ProjectEdits`: `ctx.projectsEdits.create(hostId, { name, path })` opens
  an existing project at that path or creates one. Use `rename(projectId, name)`,
  `reorder(projectId, { previousProjectId, nextProjectId })` (null at an
  edge) and `delete(projectId)`. Deletion starts asynchronously; a successful
  response with `progress: "in-progress"` is not completion.
- `ProjectSources`: `ctx.projectsSources.add(hostId, projectId, input)`
  accepts `{ type: "local_path", path }` or `{ type: "clone", remoteUrl?, targetPath? }`.
  Use `update(projectId, sourceId, { path, isDefault: true })` to change a
  path, the default, or both. `remove(projectId, sourceId)` cannot remove
  the last checkout. To manage additional folders on a checkout, use
  `folders(projectId, sourceId, signal?)`, `addFolder(projectId, sourceId, path)`,
  `updateFolder(projectId, sourceId, folderId, path)` and
  `removeFolder(projectId, sourceId, folderId)`. Paths must be absolute.

### Project workspace, execution and attachments

Three more local grants from `@get-bb/plugin/projects`:

- `ProjectWorkspace`: `ctx.projectsWorkspace.files(projectId, { query, limit })`
  lists names and paths. `paths` takes the same filters plus required
  `includeFiles` and `includeDirectories` booleans. Set `folders` to `"main"`
  or `"extra"` to restrict results. `read(projectId, { path })` takes a
  relative path with forward slashes. `commands(projectId, { provider })`
  lists the available commands. These four operations default to the
  primary host. To select a different checkout, pass either `hostId` or
  `environmentId` in the input, never both. The environment must belong
  to the project. `branches(hostId, projectId, { selectedBranch })`
  inspects a specific machine. Its optional filters are `query`, `limit`
  and `selectedBranch`.
- `ProjectExecution`: `ctx.projectsExecution.defaults(projectId)` returns
  saved defaults or null. `forNewThread(projectId, {})` resolves the
  provider and model without creating a thread. The input may include
  `parentThreadId`, `providerId`, `model` and the workspace selector above.
- `ProjectAttachments`: `ctx.projectsAttachments.upload(projectId, { filename, bytes, mimeType })`
  stores a `Uint8Array`, optionally with a MIME type. Convert a `File` or
  `Blob` with `new Uint8Array(await file.arrayBuffer())` first. Use the
  returned path with `read(projectId, path)` or
  `copy(targetProjectId, { sourceProjectId, paths })`. Copying is explicit.

All reads take an optional final abort signal. Use `{}` when a filter is
required but you want all results.

### Browsing, editing and previewing host files

Choose grants from `@get-bb/plugin/workspace`. Each call requires an
explicit host ID first. Do not repeat it inside the input. These local
server operations require an active plugin.

- `FileBrowser`: `ctx.filesBrowse.read(hostId, { path, rootPath, ref })`
  reads a Git revision. Omit `ref` for the working file (then `rootPath`
  is optional). The snapshot includes `sha256`. Use `list(hostId, { path })`
  for files or `listPaths(hostId, { path, includeFiles, includeDirectories })`
  for scored paths. Both support `query`, `includeHidden`, `excludeNames`
  and `limit`. Check `truncated` before treating a listing as complete.
- `FileEdits`: `ctx.filesEdits.write(hostId, { path, content, expectedSha256 })`
  can require a matching digest, or a missing file with `null`. Omitting
  the check allows an overwrite. Inspect `outcome`: `conflict` returns
  `currentSha256` and does not change the file. `mkdir` and `remove` take
  `{ path, recursive? }`; `move` takes `{ sourcePath, destinationPath }`.
  Each edit accepts `rootPath`. Do not retry an uncertain write blindly.
- `FilePreviews`: `ctx.filesPreviews.create(hostId, { rootPath, ttlMs })`
  returns a relative `baseUrl` and `expiresAtMs`. Keep the URL private.
  The host lease expires independently of the plugin. Omit `ttlMs` for
  the host default or choose 60,000 to 3,600,000 ms.

Browsing and preview creation take an optional final abort signal.
Cancellation does not revoke a lease already issued. The narrower
`Files` grant below gains none of these additional methods.

### Resolving a workflow input on the server

Threads 1.3 adds `origin(threadId)`, returning the provider ID and a
nullable environment ID. Inject `Environments` and `Files` separately
from `@get-bb/plugin/workspace`. `location(environmentId)` returns the
ID, owning project, host and nullable folder path. Check the project
and resolve the requested file inside that folder before calling
`ctx.files.read(hostId, { rootPath, path })`. This server-local operation
returns `content`, `contentEncoding` and `sizeBytes` for the working file.

Inject `Providers` from `@get-bb/plugin/providers` for model selection.
`list(environmentId)` returns provider IDs, availability and permission
modes. The server-local `models(providerId, { environmentId, selectedModel }, signal)`
includes selected-only models, reasoning options and any model-load error.
The last argument is optional. A cancelled request is not an empty catalog.
Use these reads after commit, not in `apply`. See the [input adapter](../plugin-pilots/retry/inputs.ts)
and [the shared resolver](../../plugins/workflows/src/source-resolution.ts).

### Owning background threads

Threads 1.4 adds `spawnChild(ownerThreadId, input)`. A child is hidden,
reuses an environment, and has the specified thread as its lifecycle
owner. Pass `projectId`, `environmentId`, `providerId`, `title`, `prompt`,
`model`, `reasoningLevel`, `permissionMode` and `metadata`. When available,
`defaults(threadId)` returns the model, reasoning level and permission mode.
Metadata
must be a plain JSON object no larger than 256 KiB. Only the host supplies
the calling plugin ID. `listOwned({ limit, offset })` returns up to 100
unarchived IDs created by this plugin, including hidden ones. Read your
own metadata with `metadata(threadId)`.

`send(threadId, { text, mode })` takes `auto` or `steer-if-active` and
returns a `sent` or `queued` delivery. Optional `visibility: "agent-only"`
and `sendAt` apply to that message. `stop(threadId)` and `archive(threadId)`
are separate operations. Do not replay commands after a failed response.

Listen to `threads/settled` for the thread ID and an `outcome`:
`completed` carries `lastAssistantText`, `failed` carries `error` and
`cancelled` carries the queued message's `originPluginId`. Each of those
fields can be null. `archived` and `deleted` carry only the ID and outcome.
This stream is not limited to your workers. Track the IDs and compare the
origin with `ctx.pluginId` before acting on a cancellation. The host holds
events for a newly spawned thread until the caller gets its ID. On restart
read `lifecycle(threadId)` and `output(threadId)`; events do not replay.
See the [installed fixture](../../tests/integration/fake/thread-children.test.ts).

## Effects in the app

Start window-local work with `ctx.effect`. It runs after commit and keeps
the plugin stylesheet in use until cleanup finishes. Do not assume the
stylesheet has loaded when the callback runs. Return a cleanup function
synchronously; cleanup itself may be async. Check `ctx.signal` before
acting on asynchronous results. Old cleanup can overlap new work.
Failure in an effect does not undo an already committed graph change.

For a badge in the thread list, inject `ThreadDecorations` from
`@get-bb/plugin/thread-decorations` and use
`ctx.threadsDecorations.set(threadId, { icon, label, tone: "running" })`
after commit. Send `null` to clear it. The host removes remaining badges
on withdrawal. A retired callback cannot paint over the next activation.
No script ID, numeric generation or async mount deadline is implied.
Keep the old entry for V1 content scripts that depend on those semantics.

## Palette and composer commands

Import `AppCommands` or `ComposerCommands` from
`@get-bb/plugin/app-commands` in the app. Declare only what you use.
Register during activation. Both grants share the installation's command
IDs and the existing shortcut rules. Only `keyScope: "pluginPage"` permits
a bare shortcut key.

- `ctx.pluginCommands.register({ id, title, defaultShortcut, run })`
  works with the focused thread and project IDs, either of which may be
  null. Close over other declared services to do the work.
- `ctx.pluginComposerCommands.register({ id, title, scopes, run })`
  targets the active editor. Filter by `thread`, `queued-message`,
  `new-thread` or `threads`. Both `isAvailable` and `run` receive scope,
  layout, and empty, running and submitting flags. Only `run` may call
  `focus()` or `insertText(text)`; finish those calls before it returns.
  It gets neither draft text nor a submission method.

Availability is synchronous. Retiring a generation invalidates saved
commands and edit callbacks. No command is automatically replayed.
Keep V1 if the command needs the full browser SDK, navigation, panels
or unrestricted composer access.

## App outlets

The private `@get-bb/plugin/app` entry exports `definePlugin`, `Outlet`,
`useService` and `useObserve`. For example, an owner can declare:

```tsx
const TasksView = defineService(
  "tasks/view",
  { rowBadge: slot<{ taskId: string }>() },
  { on: "app" },
);

function Badges({ taskId }: { taskId: string }) {
  return <Outlet of={TasksView} slot="rowBadge" props={{ taskId }} />;
}
```

Provide `TasksView` with `ctx.provide(TasksView, {})` when all its members
are slots. An extension injects the same public contract and calls
`ctx.tasksView.rowBadge.add({ id: "blocked", component: Badge })`. IDs
are unique within a contributing plugin and outlet. Only the selected
owner renders the outlet. Inside `Badge`, `useService` resolves the
contributor's injected services, not those of the component that rendered
the row. Optional registrations leave with their child scope.

Build the installed app with a matching service manifest, as in
[Keep Awake](../plugin-pilots/keep-awake/build.ts). The app gets only
its declared bindings. A paired server or worker does not confer access
to its own imports.

### Machine and environment inputs

Import `MachineInputView` or `EnvironmentInputView` from
`@get-bb/plugin/provider-inputs`. Use the provider ID as the slot ID
in `ctx.machinesInputView.machineInputs.add({ id, component })` or
`ctx.environmentsInputView.environmentInputs.add({ id, component })`.
These are independent app grants. Neither registers a provider or
starts provisioning. The picker matches both installation and provider.

The component receives a copy of `value` (possibly null). Call
`onChange({ status: "ready", value })` with JSON or
`onChange({ status: "blocked", reason })` with a nonempty reason.
Environment controls also receive `projectId` and `target` (new host
or an existing host ID). Do not reuse callbacks after leaving a
selection. The server still validates the final inputs. Machine
inputs persist and are visible to other plugins. Never include secrets.

### Pages, new-thread panels and browser toolbar

Each service in `@get-bb/plugin/app-panels` is an independent app grant.

- `Pages`: `ctx.pluginPages.page.add({ id, component, options })`. Set
  `title`, `icon` and a single `path` segment. Reserve the path once per
  installation. Optional `sidebar`, `header` and `headerTitle` flags add
  mounts of the same component. Switch on `part` to choose the layout.
  Props include `subPath` and optional `search`. Set
  `hideFromNavigation` to omit a page from the standard navigation.
- `NewThreadPanels`: `ctx.threadsNewPanels.newPanel` takes a title and
  optional icon and layout. The component receives a nullable project ID
  and a copy of the JSON params. The host opens the panel.
- `BrowserToolbar`: `ctx.pluginBrowserToolbar.toolbarItem` takes a title.
  The component can see the current URL, thread ID, tab ID and compact
  viewport flag. Keep URLs private. No browser page handle is passed.

### Sidebar views

Use `@get-bb/plugin/sidebar-views`. Each grant is independent.

- `ThreadLists`: `ctx.threadsLists.threadList` accepts `{ title, description? }`
  and receives active thread/project IDs, compact mode, the scroll element
  and `onNavigate()` to close the mobile drawer after a navigation.
- `ThreadRows`: `ctx.threadsRows.rowMetadata` takes `{ order? }`. A row
  receives IDs for its thread, parent, project, provider and section,
  plus the display title. Request other data via declared services.
- `SidebarNavigation`: `ctx.pluginNavigation.navigation` takes a title,
  optional description, placement (`list` or `rail`) and optional
  `header: true`. Render `part: "header"` with the supplied width and
  control size. The `items` region can delegate to `Original` or call
  `activate(itemId, target)` with `current`, `tab` or `split`. Hidden,
  disabled, loading and withdrawn items are unavailable.

### Thread context and timeline

`ThreadContext` from `@get-bb/plugin/thread-context-view` offers two
slots. Both require a title and group, with optional numeric order.
Register a `segment` to render the summary of an expandable area,
adding `action: true` and `details: true` for extra regions. Use
`contextItem` instead to let bb choose between a banner and a card
based on available space. For example:

```ts
ctx.threadsContextView.contextItem.add({
  id: "build",
  options: {
    title: "Build",
    group: "work",
    banner: { details: true },
    card: "row",
  },
  component: Build,
});
```

Switch on `part` in `Build`. Attach `toggleRef` to the summary button
and `collapseRef` to the collapse button. Use `onToggle` for both.
A card gets only `part` and the thread, project and environment IDs.

`TimelineViews` from `@get-bb/plugin/timeline-view` receives row data,
including potentially sensitive payloads. In
`ctx.threadsTimelineView.timeline.add` use `options: { kind: "extension" }`
and a lowercase local ID to render an extension row under your plugin
ID. Use `{ kind: "provider" }` for provider tool rows or
`{ kind: "tools", names: ["lookup"] }` to match specific bb agent tools.
Each plugin may register one of each tool renderer. Use `<Original />`
to delegate to the built-in view.

### Thread and message actions

Use `@get-bb/plugin/app-menus` during app activation. A `ThreadMenus`
registration needs a title, group, icon and `item(target)`. Return null
to hide it or return a label, icon and `run`. Optional `bulkItem(targets)`
receives the selected threads. Menu choices use distinct IDs. Only selected
threads can be passed to `requestRename(threadId)`.

`MessageMenus` grants access to visible text. Supply `item(message)`,
`selectionItem(messageWithSelection)` or both. A selection has plain text
and Markdown. `messageSeq` is the link target; `sourceSeqEnd` may differ.
The host passes `invokedFrom`, `confirm()` and an optional `requestEdit()`
to `run`. Use these callbacks only during that invocation. Neither menu
supplies a browser SDK, composer or raw host action context.

### Sidebar footer

Inject `SidebarFooter` from `@get-bb/plugin/app-footer`. Register a button
with `ctx.pluginFooter.register({ id, label, icon, run })`. Its only host
callback is `openPluginDetails()`, valid during `run`. For a panel use
`ctx.pluginFooter.disclosure.add({ id, options: { label, icon }, component })`.
The mounted component receives `dismiss()`. After commit, call
`ctx.pluginFooter.control(id, "open")`, `"close"` or `"toggle"` to control
one of your own panels. Buttons and panels share one ID space.

### A composer layout

`ComposerFrames` from `@get-bb/plugin/composer-view` adds a choice to
the existing composer selector when the bundled editor is enabled.
Register `ctx.pluginComposer.frame.add({ id, options: { title }, component })`.
The host mounts this component twice: `part` is `above` or `below` the
editor. Read `surface`, `locked` and the current `enter` action to explain
the send, queue or steer behavior. The host still mounts exactly one
editor and owns the draft and submission. This grant does not expose
text or editing callbacks. Use V1 for a full replacement editor.

### File, code and fence renderers

Import only the app services you need from `@get-bb/plugin/app-renderers`.
Register a component with `.add({ id, options, component })`. Render
`<Original />` to delegate to the bound host renderer without resolving
another replacement.

- `FileOpeners`: `ctx.filesOpeners.file` takes `{ title, extensions, filenames? }`.
  Use lowercase extensions without the dot. A source identifies a workspace,
  thread storage or host and can include an explicit `hostId`.
  Observe `lineRange` identity: a second targeted open produces a new
  range even for the same lines. It is null for untargeted opens.
- `CodeRenderers`: `ctx.filesCode.code` takes `{ title, description? }`
  and renders source content, path, overflow and highlighted lines.
  `DiffRenderers`: `ctx.filesDiff.diff` uses the same options but receives
  patch, path, view, overflow, line number preference and nullable
  `fullFileContents`. Neither grants filesystem operations.
- `FenceRenderers`: `ctx.threadsFences.fence` takes `{ languages }`.
  Reserve each lowercase language only once per installation. Check the
  streaming status before acting on incomplete content. Treat source
  and message data as untrusted.

`SettingsView` 1.1 also offers `ctx.settingsView.panel` with
`options: { title?, description?, page? }`. Set `page: "mobile"` for
a mobile panel. The existing `section` slot remains optionless. Both
slots share the installation's settings IDs.

### Home, overlays and thread details

Import these app services independently from `@get-bb/plugin/app-views`.
Each slot accepts `.add({ id, component })` plus `options` where noted.
The host checks the metadata before replacing the current generation.

- `ctx.pluginIcons.glyph` (`AppIcons`): use the exact app-wide name as
  the ID, for example `marks/receipt`. Do not pad a name with spaces.
  `ctx.pluginProviderIcons` (`ProviderIcons`) offers `agentIcon`, `machineIcon`
  and `environmentIcon`. Use the provider ID within its own kind. All
  four components receive `className`. The existing icon precedence
  applies; an app glyph may override built-in artwork.
- `ctx.pluginHome.homeSection` (`HomeView`): `options: { title }` and
  a nullable `projectId`. `ctx.pluginOverlays.overlay` (`AppOverlays`)
  takes no options or props.
- `ctx.threadsDetails` (`ThreadDetails`): use `infoRow`, `infoSection`,
  `cardRow` or `cardSection` with `options: { group, order? }`.
  Use `headerRow` or `rail` with `options: { order? }`, even if empty.
  `headerTitle` and `railOutline` take no options. Components receive
  `threadId`, `projectId` and nullable `environmentId`. Both rail slots
  additionally receive `visible`. Use explicit services for data.
- `ctx.threadsMessageLabels.messageLabel` (`MessageLabels`):
  `options: { placement: "above" }` or `{ placement: "actionRow" }`.
  An empty options object defaults to `above`. Props carry `message`
  with IDs, sequence, timestamp, role and user initiator where applicable.
  No message text or attachment data is passed.

### Thread banners, message directives and action tabs

Import `ThreadView` from `@get-bb/plugin/thread-view` in the app.
Banner IDs and tab IDs use letters, digits, underscores and hyphens.
Use a lowercase hyphenated ID starting with a letter for a directive.

```tsx
export default definePlugin({
  inject: [ThreadView],
  apply(ctx) {
    ctx.threadsView.banner.add({ id: "progress", component: Progress });
    ctx.threadsView.directive.add({ id: "run-preview", component: Card });
    ctx.threadsView.actionTab.add({
      id: "details",
      options: { title: "Details", icon: "Workflow", layout: "flush" },
      component: Details,
    });
  },
});
```

Each receives `threadId` from **its own surface**, not a global focused
thread. The banner only mounts for an existing thread. A card receives
the directive's `attributes` and `source`; the tab receives JSON `params`
or null. Validate these untrusted values before displaying or using them.
Use `openTab("details", { title, params: { runId } })` to open your own
thread action tab, or `toThread(childId)` to follow a child. The host
binds both to the contributor. A retained action cannot navigate after
withdrawal. Only the host action tab accepts registration options; the
title, icon and optional layout are validated before activation.

### Plugin configuration page

The app host provides `SettingsView` from `@get-bb/plugin/settings-view`.
Declare it in the app entry to show a section on your own plugin page:

```tsx
export default definePlugin({
  inject: [SettingsView],
  apply(ctx) {
    ctx.settingsView.section.add({
      id: "configuration",
      component: Preferences,
    });
  },
});
```

Use letters, digits, underscores and hyphens for the section ID.
Components receive no props. A section can use a server service the
app explicitly injects. The [Keep Awake app](../plugin-pilots/keep-awake/app.tsx)
shares its observable model and controls with the preview. Closing the
page unsubscribes the UI without stopping the server or machine worker.
