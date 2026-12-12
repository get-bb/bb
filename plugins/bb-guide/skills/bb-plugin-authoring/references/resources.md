# Context resource services

Use these only on opted-in Next entries. Import each token from
`@get-bb/plugin-sdk/next` and declare it in `inject`. Binding an ID
does not validate existence or perform I/O. Make requests in handlers
or workers once the server is listening. Only reads and operations
with signal support can be cancelled once dispatched. Do not replay
commands automatically.

## Machines (SDK 0.6.279)

```ts
import { background, definePlugin, hosts } from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: { background, machines: hosts },
  apply(ctx) {
    ctx.background.service("watch", async (run) => {
      run.effect(() =>
        ctx.machines.onChange((event) => {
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

Use `hosts.byId(id).get({ includeRemoved: true })` for a removed machine.
Use `host.resume()`, `host.suspend()` or `host.reconcile()` for lifecycle
commands. CLI installs live under `host.providerCli` with `start` and
`jobs.wait({ jobId, signal })`. Machine records and lifecycle are separate
from plugin daemon calls via `ctx.remote.host(contract)`.

`onChange` returns a disposer. On `reconnected`, reread authoritative
state rather than assuming every change arrived. Keep Awake demonstrates
per-attempt cleanup, invalidation and reconciliation.

## Environments (SDK 0.6.280)

```ts
const rows = await ctx.environments.list({ projectId, limit: 20 });
const env = ctx.environments.byId(id);
const { repos } = await env.repos();
await env.update({ name: "Development" });
```

Use `create({projectId, hold: "plugin", wait: true})` to create and wait
for a plugin-held checkout. Use `hold: "user"` only for a checkout meant
to outlive that owner. The server assigns plugin ownership. Do not supply a
plugin ID. List is paged; pass `offset` for subsequent pages. A thread's
`environments.attach` binds an existing environment; it doesn't create one.

App snapshots expose raw records under `data` when ready. They use the app's
detail cache. Keep using the existing presentation hook if you need computed
workspace labels or machine icons.

## Projects (SDK 0.6.281)

```ts
const project = ctx.projects.byId(projectId);
const branches = await project.branches({ hostId });
const execution = await project.newThreadExecution({ environmentId });
const folders = await project.sources.folders.list({ sourceId });
```

A branch listing requires a machine. For reads that accept a workspace
selector, choose either `hostId` or `environmentId`, never both.
Use `defaultExecutionOptions()` for stored defaults and `newThreadExecution`
to resolve a selection for a new thread. The project ID is bound for
files, prompt history, attachments, sources, folders and machine settings.
A raw upload needs a filename. The app projection is read-only and
does not include machine settings or the sidebar bootstrap.

## Provider discovery (SDK 0.6.285)

Inject providers. Use ctx.providers.catalog() for registered providers or ctx.providers.list({ environmentId }) for availability. The synchronous ctx.providers.byId(id) binds models, state, usage and setEnabled. Model reads accept a host plus optional project or an environment, never both.

Check `modelLoadError` and preserve `selectedOnlyModels` for existing selections. Use `provider.usage({ hostId })` for machine usage. An absent health record yields null. Only call `setEnabled(boolean)` to change the global setting.

## Provider authoring (SDK 0.6.286)

Register providers in the server entry with ctx.providers.register(declaration). Choose placement and use serverBridge only for server placement. Registration follows the plugin lifetime. Use provider.contributeEnv and provider.contributeEnvHealth on ctx.providers.byId(id) for per-provider integration.

## Typed interaction requests (SDK 0.6.292)

Share defineInteraction({ id, input, output }) from /next/app. Inject interactions from the same React-free entry on the server; request(contract, payload, { threadId, title, signal }) validates Standard Schema v1 wire data and returns a submitted value or a cancellation reason. An invalid submission rejects rather than reporting dismissal.

Use timeoutMs, presentation and describeSubmission for the existing request lifecycle. Keep schemas deterministic: both endpoints validate wire values independently. Only the receiving end consumes transformed output.

## File reads (SDK 0.6.294)

Inject files from /next on the server. ctx.files.onHost(hostId) binds a host without looking it up; defaultHost() explicitly requests normal SDK routing. Use read({ path, rootPath, ref }), list or listPaths. A revision needs the repository root and absolute working-tree path.

Pass signal to cancel an individual read. Disposing the Context cancels all of its outstanding reads.

## File edits and previews (SDK 0.6.295)

A host-bound file handle also exposes write, mkdir, move, remove and createPreview. Use expectedSha256 to guard edits, null for create-only, and handle a conflict explicitly. Keep rootPath on root-scoped operations. Preview requests accept ttlMs and signal.

Require SDK 0.6.295 when using these methods. Doctor detects the files import, not individual handle members. Disposal prevents new writes but does not undo a mutation already sent.

## Terminal sessions (SDK 0.6.296)

Inject terminals from /next on the server. list({ scope }) and create({ scope, cols, rows, start }) use thread, environment or host_path scopes. Creation returns a handle with initial metadata. byId(id) binds without reading. Use get, rename(title), resize, input({ dataBase64 }), output({ sinceSeq }), restart and close({ mode: 'if-clean' }). Restart creates a replacement shell rather than replaying the original command. Bind the new session with ctx.terminals.byId((await handle.restart()).id); the old handle keeps its original id.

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

## Resource change listeners (SDK 0.6.305)

Use onChange(listener, options?) on injected server threads, projects, environments, hosts and system. Filter with threadId, projectId, environmentId or hostId on the respective resource. system.onConfigChange listens only for configuration changes. Pass a signal for a shorter lifetime or call the returned stop function.

Listeners stop on unload. These are change notifications, not snapshots; reread authoritative state when needed. hosts.onChange also reports reconnection. Bind these listeners to a watch signal for demand-driven work.

## Connection lifecycle (SDK 0.6.306)

Inject realtime from /next/realtime on the server for onConnection(listener, { signal }). Inspect state and reconnected separately. For host invalidation, hosts.onChange already includes a reconnected event; do not install a second connection listener.

Use the worker signal for a shorter lifetime. Stop early with the returned function; unloading always releases the subscription.

## Observed stream producers (SDK 0.6.307)

After ctx.provide(service, methods), register ctx.whileObserved(service, method, ({ input, signal }) => cleanup). The first watcher starts the producer and the last one aborts its signal. For a keyed stream, use { key, signal } instead. Registration does not start work.

Use synchronous setup with an optional cleanup function. Pass signal to async work and resource listeners. Input is validated and transformed with the declared schema. A keyed stream accepts a keys array and returns a record; each watched key is checked as a single-key read.

## Input-scoped stream invalidation (SDK 0.6.308)

ctx.invalidate(service, method, input) refreshes a single wire input, or intersecting keys for a keyed stream. Omit input to refresh the whole method. Use stream({ keyed: true, input, output }) for keys-array reads returning a record.

Repeated keys share a watch; different filters remain distinct. Pass the original JSON input, not transformed values. tagsForKey bridges existing RPC cache tags during migration. Prefer scoped refresh over flushing unrelated reads.

## Plugin-owned transient events (SDK 0.6.309)

Import defineChannel and realtime from /next/realtime. Share a channel declared with defineChannel(name, schema). Inject realtime explicitly: await ctx.realtime.publish(channel, value) on the server; ctx.realtime.on(channel, listener) in the app returns a stop function. Use streams for durable state.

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

Use ctx.on with thread.changed, project.changed, environment.changed, host.changed, system.changed, system.configChanged or connection.changed and the corresponding injected capability. Declare service events with defineService(key, methods, { events }). The owner calls await ctx.emit(service, name, payload); its app calls ctx.remote.alias.$on(name, handler).

Event handlers can be stopped early. Preserve exact wire names with channels only when migrating. Declare the service with ctx.provide before emitting. Service events use the existing plugin broadcast and must not contain secrets.

## Observable service state (SDK 0.6.311)

Declare state({ input, output }) next to remote methods. Implement a null-input member with observable(initial), or supply { read, watch } for externally owned data. The app calls useObserve(ctx.remote.alias.member(input)); no request starts during render. Use defineService<Model>(key) for app-local models.

A cell publishes changes on set(value). For external sources, watch owns the producer until the last release. The result of ctx.provide has refresh(method, input?) for external changes. The new service projection needs SDK 0.6.311; older bundles keep their own projection.
