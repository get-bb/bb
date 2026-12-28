# Context resource services

Use these only on opted-in Next entries. Declare dependencies by name in
`inject`, or import tokens from `@get-bb/plugin-sdk/next` for aliases. SDK 0.6.324+ takes the ID first
for operations on a single resource. Make requests in handlers
or workers once the server is listening. Only reads and operations
with signal support can be cancelled once dispatched. Do not replay
commands automatically.

## Machines (SDK 0.6.324 example)

```ts
import { background, definePlugin, hosts } from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: { background, machines: hosts },
  apply(ctx) {
    ctx.background.service("watch", async (run) => {
      run.effect(() =>
        ctx.on("host/changed", (event) => {
          if (event.type === "reconnected") console.log("Refresh all machines");
          else console.log("Refresh", event.id);
        }),
      );
      await ctx.machines.list({ signal: run.signal });
      await run.sleep();
    });
  },
});
```

Use `hosts.get(id, { includeRemoved: true })` for a removed machine.
Use `hosts.resume(id)`, `hosts.suspend(id)` or `hosts.reconcile(id)` for lifecycle
commands. CLI installs live under `hosts.providerCli` with `start` and
`jobs.wait(id, { jobId, signal })`. Machine records and lifecycle are separate
from plugin daemon calls via `ctx.remote.host(contract)`.

`ctx.on` returns a disposer. On `reconnected`, reread authoritative
state rather than assuming every change arrived. Keep Awake demonstrates
per-attempt cleanup, invalidation and reconciliation.

## Environments (SDK 0.6.324)

```ts
const rows = await ctx.environments.list({ projectId, limit: 20 });
const { repos } = await ctx.environments.repos(id);
await ctx.environments.update(id, { name: "Development" });
```

Use `create({projectId, hold: "plugin", wait: true})` to create and wait
for a plugin-held checkout. Use `hold: "user"` only for a checkout meant
to outlive that owner. The server assigns plugin ownership. Do not supply a
plugin ID. List is paged; pass `offset` for subsequent pages. A thread's
`environments.attach` binds an existing environment; it doesn't create one.

App snapshots expose raw records under `data` when ready. They use the app's
detail cache. Keep using the existing presentation hook if you need computed
workspace labels or machine icons.

## Projects (SDK 0.6.324)

```ts
const branches = await ctx.projects.branches(projectId, { hostId });
const execution = await ctx.projects.newThreadExecution(projectId, {
  environmentId,
});
const folders = await ctx.projects.sources.folders.list(projectId, {
  sourceId,
});
```

A branch listing requires a machine. For reads that accept a workspace
selector, choose either `hostId` or `environmentId`, never both.
Use `defaultExecutionOptions(projectId)` for stored defaults and `newThreadExecution`
to resolve a selection for a new thread. Pass the project ID first for
files, prompt history, attachments, sources, folders and machine settings.
A raw upload needs a filename. The app projection is read-only and
does not include machine settings or the sidebar bootstrap.

## Provider discovery (SDK 0.6.324)

Inject providers. Use ctx.providers.catalog() for registered providers or ctx.providers.list({ environmentId }) for availability. Pass the provider ID first to models, state, usage and setEnabled. Model reads accept a host plus optional project or an environment, never both.

Check `modelLoadError` and preserve `selectedOnlyModels` for existing selections. Use `provider.usage({ hostId })` for machine usage. An absent health record yields null. Only call `setEnabled(boolean)` to change the global setting.

## Provider authoring (SDK 0.6.323)

Register providers in the server entry with ctx.providers.register(declaration). Choose placement and use serverBridge only for server placement. Registration follows the plugin lifetime. Grant provider/environment and provider/environmentHealth separately. Use ctx.on('provider/environment', resolve, { providerId }) and the same filter for health. Only contributors for this provider are eligible.

## Typed interaction requests (SDK 0.6.292)

Share defineInteraction({ id, input, output }) from /next/app. Inject interactions from the same React-free entry on the server; request(contract, payload, { threadId, title, signal }) validates Standard Schema v1 wire data and returns a submitted value or a cancellation reason. An invalid submission rejects rather than reporting dismissal.

Use timeoutMs, presentation and describeSubmission for the existing request lifecycle. Keep schemas deterministic: both endpoints validate wire values independently. Only the receiving end consumes transformed output.

## File reads (SDK 0.6.294)

Inject files from /next on the server. ctx.files.onHost(hostId) binds a host without looking it up; defaultHost() explicitly requests normal SDK routing. Use read({ path, rootPath, ref }), list or listPaths. A revision needs the repository root and absolute working-tree path.

Pass signal to cancel an individual read. Disposing the Context cancels all of its outstanding reads.

## File edits and previews (SDK 0.6.295)

A host-bound file handle also exposes write, mkdir, move, remove and createPreview. Use expectedSha256 to guard edits, null for create-only, and handle a conflict explicitly. Keep rootPath on root-scoped operations. Preview requests accept ttlMs and signal.

Require SDK 0.6.295 when using these methods. Doctor detects the files import, not individual handle members. Disposal prevents new writes but does not undo a mutation already sent.

## Provisioning providers

SDK 0.6.326+: Inject environmentProviders to register an environment or composition and recheck waiting work. Inject machineProviders separately to register a machine provider, read getResource(hostId) or bootstrap a machine with the provisioning signal. Resource reads (environments and hosts) do not grant registration.

## HTTP and server information

SDK 0.6.325+: Inject http for ctx.http.route(method, path, handler, options), ctx.http.websocket(path, handler, options) and ctx.http.caller(context). Routes default to local auth. Use oauthScope only with local HTTP routes. SDK 0.6.344+: prefix: true also serves every path below the route; an exact route wins, then the longest prefix. Inject server separately for appUrl (nullable), dataDir and loopbackBaseUrl. Read loopbackBaseUrl after startup, not in apply.

## Terminal sessions (SDK 0.6.324)

Inject terminals from /next on the server. list({ scope }) and create({ scope, cols, rows, start }) use thread, environment or host_path scopes. Creation returns id and initial metadata. Use get(id), rename(id, title), resize(id, size), input(id, { dataBase64 }), output(id, { sinceSeq }), restart(id) and close(id, { mode: 'if-clean' }). Restart returns a replacement session; use its new id.

Pass start.mode as shell, command or argv. Use nextSeq from output as the next cursor; truncated means the saved buffer could not return the entire range. Closing is explicit. Unloading a plugin cancels reads but does not terminate a user session.

## System reads (SDK 0.6.299)

Inject system from /next on the server. Read config(), version({ force: true }) or attention() with an optional signal. The primaryHostId in config may be null. Select the host explicitly before using files.onHost(id).

These reads use the caller SDK and end with the plugin. attention returns a boolean flag, not a stream of notifications. System configuration belongs to bb, unlike plugin-owned settings.

## System settings commands (SDK 0.6.302)

On the server inject systemSettings from /next/system separately from system reads. Use updateGeneral with a complete settings object, replaceKeyboard with the full override list, updateExperiments with a patch, or reload() to reload configuration. These commands change bb, not plugin-owned settings.

Only make changes the user requested. Read the latest generalSettings via system.config() before constructing a replacement. General and keyboard settings do not have UI preference revision guards. Aborting the owner prevents new writes; it cannot roll back dispatched changes.

## Platform operations (SDK 0.6.303)

Inject platform from /next/system on the server for explicit administrative operations. updates has status, apply, acknowledge, schedule, cancel and setAuto. cli has status, install, remove, skillsStatus and installSkills. mobile has downloads and releases. quitStatus() only reads desktop state.

An update may interrupt running threads. Pass the user's explicit confirmation to apply({ confirmInterruptingThreads }); never infer it from a status read. Pass explicit hostIds to installSkills. Calling mobile.downloads() is synchronous. Commands are not rolled back on disposal.

## AI services and machine configuration (SDK 0.6.304)

Server-only tokens from /next/system: aiServices has list, select, test and transcribe({ file, signal }); machineEnvironment has list, set, remove and replace. They are separate from system reads and platform operations. Machine environment values remain redacted on reads.

AI selection affects bb-wide task routing. Test only supports text tasks. Do not log environment inputs; a null replacement value preserves an existing variable. Replacement is a complete set, not a patch. These APIs are independent of plugin settings.

## Resource listeners and watch lifetime (SDK 0.6.312)

Inject the resource, then use `ctx.on("host/changed", listener, { hostId, signal })`.
The host listener includes reconnects. Thread, project and environment
events support their corresponding ID filters. Stop early with the returned
function or scope the listener to a watch signal. For the connection itself
use `ctx.on("connection/changed", listener)` and inspect state and reconnected.

State sources provide read and optional synchronous watch. Watch receives
validated input and a signal, and may return cleanup. With `keyed: true`,
use a keys-array input, record output and watch each distinct key. Refresh
with the original JSON input to update intersecting keys; omit it to update
all reads of the member. Keep tagsForKey only for existing cache aliases.

### Service event delivery

Same plugin only. Delivery is live, ordered per listener and not replayed after reconnect. Standard Schema validates the JSON input at publication and at receipt. The app listener receives parsed output. Stop on unmount or pass a shorter signal; generation unload releases all listeners.

### Verify a mixed rollout

- Keep the RPC wire name and use `tagsForKey` to match existing key tags.
  Change one key shared by two batches. Both batches should refresh; a
  disjoint batch should not. Confirm the old refresh command still works.
- Mount two subscribers for the same input. Removing the first must not
  stop the producer. Removing the last must release it, even on unload.
- Publish a channel event while the panel is unmounted. Remounting should
  read current state and receive the **next** event, not replay the old one.
  Plugin signals are broadcast to connected clients. The app filters by
  plugin ID and channel; neither is an access control. Never send secrets.

## Service events and change listeners (SDK 0.6.310)

SDK 0.6.313+: definePlugin from @get-bb/plugin-sdk/next selects a server by default, runtime: "app" for a UI entry or runtime: "host" for a worker. Use inject: ["threads"] to get ctx.threads. A runtime: "shared" plugin mounted with ctx.use(reader, config) only receives its declared commands and events.

Use ctx.on or ctx.once with thread/changed, project/changed, environment/changed, host/changed, system/changed or system/configChanged and the corresponding injection. connection/changed needs no product. Declare service events with defineService(key, methods, { events }). The publisher declares provides: { tasks }, calls ctx.provide("tasks", methods) and awaits ctx.emit("tasks/changed", payload). A required server reader or the owning app uses inject: { tasks } and ctx.on("tasks/changed", handler).

Event handlers can be stopped early. Preserve exact wire names with channels only when migrating. Declare the service with ctx.provide before emitting. Service events use the existing plugin broadcast and must not contain secrets.

## Observable service state (SDK 0.6.311)

Declare state({ input, output }) next to remote methods. Implement a null-input member with observable(initial), or supply { read, watch } for externally owned data. The app calls useObserve(ctx.tasks.member(input)); no request starts during render. Use defineService<Model>(key) for app-local models.

A cell publishes changes on set(value). For external sources, watch owns the producer until the last release. The result of ctx.provide has refresh(method, input?) for external changes. The new service projection needs SDK 0.6.311; older bundles keep their own projection.
