# Context plugins (SDK 0.6.313)

One entry builder, one injection vocabulary and one listener surface.
See the [SDK decisions](decisions.md) before extending the API. The
[native loader comparison](native-loader.md) explains the engine choice.
This is an opt-in preview; the stable SDK and default generator are unchanged.

## The three intents

| Intent                    | App code                             | Semantics                                   |
| ------------------------- | ------------------------------------ | ------------------------------------------- |
| Do something or read once | `await ctx.tally.add({ amount: 1 })` | Ordinary call. No automatic retry or cache. |
| See what is true now      | `useObserve(ctx.tally.count())`      | Current snapshot, then updates.             |
| React to an occurrence    | `ctx.on("tally/milestone", handler)` | Future events only.                         |

An event is not state. A reconnect rereads state; it never replays a toast.
Use cursor-based history if missing an occurrence would be a correctness bug.

## Core

Use `definePlugin` with server (default), `runtime: "app"` or
`runtime: "host"`. Keep their distinct lifetimes: asynchronous server
activation, synchronous app registration with mounted effects, and
a daemon worker with shorter calls. A [shared reader](../../tests/cordis-trial/native-retry.ts)
uses `runtime: "shared"`. Both parents declare its services and call
`ctx.use(reader, report)`, which returns a disposer. The child receives
only its declared projected commands, subscriptions and signal. It
cannot depend on private methods or the different meanings of state.

- Local list: `inject: ["threads", "logger"]`. Use a map for aliases. No ambient capabilities.
  Missing required services suspend server activation. Use `ctx.get(token)`
  for optional local plugin services at the point of use.
- SDK 0.6.320+: use `watch({ input, signal, refresh })` (or `key`) in a
  server state source. Connect synchronously and return cleanup. The host
  reconciles after setup; call `refresh()` when a source changes or becomes
  ready asynchronously. No tags or query client are needed.
- Server SDK 0.6.319+: use `ctx.inject([notes], child => { ... })` or a service
  alias map to follow optional local providers. Setup runs after commit with
  declared methods, service events and a signal, not the parent Context.
  Return synchronous cleanup. Withdrawal aborts the child; replacement starts
  a new one. Failed drafts are invisible. Calling the disposer stops following.
- On the server (SDK 0.6.318+), `ctx.pluginId` is read-only metadata and
  `ctx.on("plugin/install", handler)` runs only on a fresh user install.
  Neither adds a dependency.
- Use `inject: { tally }` on both sides. A server gets the required local
  service, its app gets the projected client. Both receive `ctx.tally`.
  No RPC fallback when a local provider disappears.
- `ctx.provide(token, implementation)` publishes on successful activation.
  Server methods stay guarded and asynchronous across plugin boundaries;
  app-local models can be plain objects.
- `ctx.on(name, listener, options?)` owns a local subscription. Use slash names
  for lifecycle, resource and service events. Resource events require their
  injected capability and can pass an ID filter and shorter signal.
- `ctx.emit("tally/milestone", payload)` sends an explicitly declared event.
  Only the owner may send. Share the declaration with its own app entry.
  The existing broadcast is not private. Never put secrets in it.
- `ctx.effect(setup)` and `ctx.signal` cover work outside the framework.
  Do not manually wrap a registration already owned by the generation.

```ts
export default definePlugin({
  inject: ["threads", "logger"],
  apply(ctx) {
    ctx.on("thread/changed", ({ id }) => {
      if (id) ctx.logger.info(id);
    });
  },
});
```

No magic lookups. A handle binds an identity. Reading a related project
requires injecting projects and explicitly resolving the project's ID.

## A complete contract, server and app

One declaration, no decorators and no compiler plugin. Only the remote
members and declared events cross the wire. Use Standard Schema v1 at
the boundary. Local models do not need a wire schema.

```ts
import { defineService, remote, state } from "@get-bb/plugin-sdk/next";
import * as v from "valibot";

export const tally = defineService(
  "tally:main",
  {
    count: state({ input: v.null(), output: v.number() }),
    add: remote({
      input: v.object({ amount: v.number() }),
      output: v.number(),
    }),
  },
  { events: { milestone: v.number() } },
);
```

```ts
import { definePlugin, observable } from "@get-bb/plugin-sdk/next";
import { tally } from "./contract.js";

export default definePlugin({
  provides: { tally },
  apply(ctx) {
    const count = observable(0);
    ctx.provide("tally", {
      count,
      async add({ amount }) {
        const before = count.getSnapshot();
        const next = before + amount;
        count.set(next);
        if (before < 10 && next >= 10) await ctx.emit("tally/milestone", next);
        return next;
      },
    });
  },
});
```

```tsx
import { useEffect, useState } from "react";
import { definePlugin, slots } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { createContextHook, useObserve } from "@get-bb/plugin-sdk/next/react";
import { tally } from "./contract.js";

const app = definePlugin({
  runtime: "app",
  inject: { slots, tally },
  apply(ctx) {
    ctx.slots.register(settingsSection, { id: "tally", component: Tally });
  },
});
const useApp = createContextHook<typeof app>();

function Tally() {
  const ctx = useApp();
  const { tally } = ctx;
  const count = useObserve(tally.count());
  const [notice, setNotice] = useState("");
  useEffect(
    () => ctx.on("tally/milestone", (n) => setNotice("Reached " + n)),
    [ctx],
  );
  if (count.status === "loading") return <p>Loading…</p>;
  if (count.status === "error") return <p>{count.error.message}</p>;
  return (
    <section>
      <output>{count.data}</output>
      <button
        onClick={() => {
          void tally.add({ amount: 1 }).catch(() => setNotice("Add failed"));
        }}
      >
        Add one
      </button>
      <p role="status">{notice}</p>
    </section>
  );
}
export default app;
```

The counter is in memory on purpose. A CLI command can call the same write
implementation. No invalidation or synthetic change event in the common path.

## External state and adapters

A repository is not a counter. A file system can change outside bb. A
service can instead implement a state member with `read` and optional
`watch` functions. The runtime owns first/last demand and the watch signal.
When an external writer cannot return a new value, the **publication** can
request a refresh of one input or the whole member. This is an escape
hatch for external state, not a general cache API on Context.

```ts
const published = ctx.provide(git, {
  status: {
    read: ({ keys }) => readStatuses(keys),
    watch: ({ key, signal, refresh }) => watchRepository(key, signal, refresh),
  },
});
published.refresh("status", { keys: [changedId] });
```

For a forkable package, SDK 0.6.328+ can resolve `defineService(":layout",
methods)` separately for each installed copy. Use `provides: { layout }`
and `ctx.provide("layout", implementation)` on the server. The app declares
`inject: [layout]`. Neither entry has to hard-code a package ID. The same
declaration can be used by two installations without either consuming the
other's commands, events or snapshots. For server dependencies, optional
injection and `ctx.remote.connect`, keep an explicit owner. A namespace
with no colon is still for discovery only.

A migrated `state` member can declare `legacyTag: "preferences"` to keep
one pre-existing whole-snapshot cache name instead of the generated name.
Omit it for new services. It does not change `refresh(method, input)` or
key aliases, and callers cannot pass tags to `refresh`.

For V1 readers grouped by resource (SDK 0.6.329+), declare
`legacyGroup: { name: "runs", by: "threadId" }` on each participating
`state` member. `publication.refresh("active", { threadId })` then sends
only `runs:<threadId>` within this owner. It refreshes loaded matching
views, including separate run IDs and V1 consumers, not every thread.
Use a required string field; pass the canonical ID when refreshing. The
app reads the validated field. Do not combine this with keyed batches
or `legacyTag`. Whole-method and exact watch refreshes remain independent.

A live app read is a lazy store with `getSnapshot` and `subscribe`.
It must not fetch on render. Equivalent active inputs share work; an
unused render must not leak a permanent registry entry. Keep data and
errors scoped to the owner. Preserve the old wire method and tag aliases
for mixed clients. Only reload intersecting keys. A one-off server call
remains an ordinary call, not an app store.

See [Git, Docs and Workflows](../plugin-sdk-parity.md#reactive-pilots-and-rpc-review-m6183)
for the compatibility boundary. Keep tag translation inside an existing
plugin that still serves old clients; new services can use the scoped
callback directly. Use optional local injection for a live service and
typed discovery for an RPC-only installation. A rejected local call is
not a reason to issue the same operation a second time over RPC.

## Server decisions (SDK 0.6.322+)

Use the same `ctx.on` for notifications and decisions. The event contract
determines whether core uses your answer. Declare the exact decision in
`inject`; this grants only the right to answer, not the ability to emit,
read threads, purge rows or send messages. No extra service property is
created. A map can mix these grants with service aliases:
`inject: { "message/beforeDispatch": "@bb/message/beforeDispatch", work: threads }`.

```ts
export default definePlugin({
  inject: ["message/beforeDispatch"],
  apply(ctx) {
    ctx.on("message/beforeDispatch", ({ submission }) => {
      if (submission?.pluginId === ctx.pluginId)
        return { action: "reject", message: "Use the review step first" };
      return { action: "proceed" };
    });
  },
});
```

Register during apply, at most once per checkpoint across V1 and Next.
Only committed owners answer. Use the returned disposer or a shorter
`{ signal }`. `ctx.once` withdraws before calling the handler: don't use
it to enforce a recurring hold. [Dispatch inventory](dispatch-inventory.md)
explains why each policy uses a different combination of listener results.

- [Drafts](../../plugins/drafts/server.ts) reads `submission` for new
  messages and checks the first queued row on retries. Message dispatch
  collects waits, stops at rejection and fails the attempt on a bad result.
- [Concurrency Limit](../../plugins/concurrency-limit/server.ts) calls
  `await ctx.threads.queue.recheck()` with the additional `threads` grant when capacity changes.
  Only a live plugin can ask. The promise resolves on scheduling; the
  caller never waits on the dispatch lock it may already hold.
- [Storage Retention](../../plugins/storage-retention/src/server.ts) uses
  `ctx.on("thread/beforePurge", handler)` to hold deletion while
  a cold copy is pending. Failures keep the rows. The next purge pass
  asks again without a manual wakeup.

## Finding implementations (SDK 0.6.321+)

Prefer injection when the owner is known. To call its RPC endpoint
explicitly without waiting for local activation, use
`ctx.remote.connect(tally).add({ amount: 1 })`. Calling a particular
machine still uses `ctx.remote.host(contract)` and a host ID.

Use `await ctx.discover(service)` when the set of installed providers can
vary. It searches by the projected **wire name**, across owners, including
V1 endpoints. With multiple projected methods, choose which one must be
published. When there is no single owner, omit it from the declaration:

```ts
const usage = defineService("provider-usage.v1", {
  listResources: remote(listSchema),
  getResource: remote(getSchema),
});
const sources = await ctx.discover(usage, { by: "listResources", signal });
```

This contract is only for discovery. It matches
`provider-usage.v1.listResources`; use `method` to preserve another name.
Each source includes `pluginId`, `displayName` and typed calls. Follow up on
the same client. A match does not promise that `getResource` exists or that
the provider will stay installed. Handle per-source failures. When looking
for one specific owner, verify its ID before calling, as
[Workflows does](../../plugins/workflows/src/retry-handoff.ts).

`ctx.parallel("local/…", ...)` waits for registered listeners inside this
entry. It cannot list providers or address a subsequent call. In
[Harness](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/docs/api-gateway.md#L80-L82)
the client assembly explicitly selects remote namespaces. Its Forge service
[reads providers from its registry](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/forge/src/index.ts#L591-L604)
and uses [parallel dispatch](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/experimental/forge/src/index.ts#L887-L889)
to announce changes. In bb the existing RPC registry already tracks
independently installed implementations. No second registry is needed.

## Migrating an earlier preview entry

- Keep `definePlugin` for server entries. Replace `defineAppPlugin` and
  `defineHostPlugin` with `definePlugin` and set `runtime` to `"app"` or `"host"`. Keep the entry's
  activation, mount and worker-call lifetimes separate.
- Use a list for default names. `inject: [tally]` binds `ctx.main` because
  the key is `tally:main`; the explicit alias in the example binds
  `ctx.tally` instead. Use the same alias for event names.
- Move app `remotes` into `inject`. For a former server `remotes` alias
  use `ctx.remote.connect(service)` if RPC is intentional, not required
  injection. Replace `defineRemote` with `defineService`: use
  `remote({ ...contract[wire], method: wire })` for existing schemas.
  Use `ctx.discover(service, { by: "alias" })` instead of
  `ctx.remote.discover`. Existing V1 query hooks accept `{ contract, method }`
  directly.
- Use `ctx.on("scope/event", handler)` rather than dotted lifecycle names
  or a client's `$on`. Declare `provides` for named publication and keep
  existing wire names and storage keys. Private `local/…` dispatch is
  scoped to one generation and does not broadcast.
- Set `engines.bbPluginSdk` to `>=0.6.321` for these discovery and RPC
  forms. The base `definePlugin` entry needs `>=0.6.313`. Existing bundles
  use their original adapter. Stable entries and the default generator are unchanged.

## Agent and provider contributions (SDK 0.6.323+)

Grant the event, not an entire service. Return synchronously for agent
configuration, instructions and MCP servers. Returning an empty selection
opts out of default tools and skills; removing the listener restores defaults.

```ts
export default definePlugin({
  inject: [
    "agent/configure",
    "agent/instructions",
    "agent/mcpServers",
    "provider/environment",
    "provider/environmentHealth",
  ],
  apply(ctx) {
    ctx.on("agent/configure", () => ({ skills: ["notes"] }));
    ctx.on("agent/instructions", ({ projectId }) => "Working in " + projectId);
    ctx.on("agent/mcpServers", () => null);
    const target = { providerId: "example" };
    ctx.on(
      "provider/environment",
      ({ hostId }) => [
        { name: "NOTES_HOST", value: hostId, reason: "Notes workspace" },
      ],
      target,
    );
    ctx.on("provider/environmentHealth", () => null, target);
  },
});
```

The host asks only eligible owners for the selected provider. Environment
contributions may be async. Health uses the first valid non-null answer
from an environment contributor. Register during apply; the returned
disposer, signal and one-shot option remove the underlying registration.
Existing V1 and compiled Next contributions keep the same owner slots.

### Workspace instructions and skill roots (experimental, SDK 0.6.330+)

Use one server listener to supply the same project skills to the command
picker, project skills API, CLI and agent. Set `engines.bbPluginSdk` to `>=0.6.330`.

```ts
export default definePlugin({
  inject: ["agent/workspaceSources"],
  apply(ctx) {
    ctx.on(
      "agent/workspaceSources",
      ({ additionalWorkspaceFolders, session }) => {
        if (!additionalWorkspaceFolders.length) return null;
        const skillRoots = additionalWorkspaceFolders.map((folderPath) => ({
          folderPath,
          relativePath: ".agents/skills",
        }));
        return session
          ? { skillRoots, instructions: "Run tests in each folder you change." }
          : { skillRoots };
      },
    );
  },
});
```

The listener receives `projectId`, `hostId`, `workspacePath` and
`additionalWorkspaceFolders` on that host. Before an environment is ready,
catalogs use the checkout and `environmentId` is null. Ready environments
use the selected worktrees. A configured folder can be missing on disk.
Use `ctx.files.onHost(hostId)` with the files grant for asynchronous reads.

For catalog lookups `session` is null. During thread start and turn
submission it contains `threadId` and `providerId`. Keep the listener
idempotent and avoid calling the catalog from it. bb awaits each listener
before assembling provider configuration. A throw, invalid result or
10-second timeout fails the request with the plugin ID. Return null when
the plugin has nothing to add. A running provider may keep its original
configuration until a new session.

Instruction text is attributed to the plugin and limited to 32,768
characters. Use a supplied folder path and a slash-separated relative
directory beneath it for each skill root. bb scans these as read-only
shared project skills using the existing skill priority and provider support.

## Resource methods (SDK 0.6.324+)

For new Next source, pass the ID to the operation. No lookup or extra
request is required. Set `engines.bbPluginSdk` to at least `>=0.6.324`
when migrating. Keep the service grant and its cancellation scope.

```ts
const thread = await ctx.threads.get(threadId);
await ctx.threads.send(thread.id, "Continue");
const branches = await ctx.projects.branches(projectId, { hostId });
const repos = await ctx.environments.repos(environmentId);
await ctx.hosts.providerCli.jobs.wait(hostId, { jobId, signal });
const models = await ctx.providers.models(providerId, { hostId });
await ctx.terminals.close(terminalId, { mode: "if-clean" });
```

In React, use `useObserve(ctx.threads.observe(threadId))` or
`useObserve(ctx.providers.models(providerId, route))`. No read
starts in render. Cache identities, the last unsubscribe and owner
cancellation are unchanged.

Before the migration, `byId(id)` returned a handle. Replace
`service.byId(id).group.method(args)` with
`service.group.method(id, args)`, including previously saved handles.
`threads.spawn`, `threads.fork` and `terminals.create` return
`{ id, initial }`; read again with `get(id)`. Restarting a terminal
returns a replacement session, so use its new ID.

| Overlap                                | Single-resource call                                      | Collection contract                                                   |
| -------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------- |
| Thread retry                           | `threads.retry(id, options)`                              | Already the same operation.                                           |
| Queue list                             | `threads.queue.list(id, options)`                         | `list(filters?)` reads workspace rows, not the thread's message list. |
| Queue send and cancel                  | `send(threadId, rowId, mode?)`, `cancel(threadId, rowId)` | Both still accept a queue row.                                        |
| Relationship ancestors and descendants | Pass one ID and optional read options.                    | Pass a batch with `threadIds`.                                        |
| Provider models and usage              | Pass a provider ID and optional route.                    | An options object keeps the directory read.                           |
| App host observation                   | `hosts.observe(id)`                                       | `hosts.observe()` observes the list.                                  |

The definition records which projection to use. Old compiled entries
without the direct-method marker still receive the previous methods,
including the creation handles. They delegate to the same operations.
This does not change the stable SDK or introduce a second transport.
