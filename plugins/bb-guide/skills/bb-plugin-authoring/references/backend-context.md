# Plugin SDK Next

## Server Context preview

Keep the existing factory or opt in just `bb.server`. Set
`engines.bbPluginSdk` to `>=0.6.313` when rebuilding with `definePlugin`.
Declare dependencies per entry. Undeclared services are absent at runtime.
Use names in a list, or tokens from `@get-bb/plugin-sdk/next` for aliases.
System-only tokens come from `/next/system`; UI tokens from `/next/app`.
See client-context.md for shared readers, private hooks and named events.

| Entry  | Available tokens                                                                                                                                                                                                                                                                                                      |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server | `platform`, `machineEnvironment`, `aiServices`, `systemSettings`, `preferences`, `system`, `terminals`, `files`, `workspace`, `mentions`, `interactions`, `sidebar`, `dialogs`, `providers`, `agents`, `logger`, `settings`, `storage`, `cli`, `background`, `hosts`, `environments`, `projects`, `threads`, `legacy` |
| App    | `hosts`, `environments`, `projects`, `providers`, `threads`, `preferences`, `system`, `terminals`, `workspace`, `sidebar`, `dialogs`, `navigate`, `composer`, `slots`, `legacy`                                                                                                                                       |
| Host   | `paths` on the worker; `legacy` on the individual call                                                                                                                                                                                                                                                                |

Use `inject: ["storage", "logger"]` to bind `ctx.storage` and `ctx.logger`.
For aliases, use `inject: { storage, bb: legacy }` for `ctx.storage` and `ctx.bb`.
Prefer narrower tokens. Inject `cli` to call `ctx.cli.register(defineCli(...))`.

For server decisions require SDK 0.6.322+. Grant the event itself, not a
service. Register at most one listener per checkpoint during apply. Keep
decisions short, idempotent and safe to ask again.

```ts
import { definePlugin } from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: ["message/beforeDispatch"],
  apply(ctx) {
    ctx.on("message/beforeDispatch", ({ submission, queuedMessages }) => {
      const waiting = queuedMessages[0]?.waitingOn;
      const mine =
        waiting?.kind === "plugin" && waiting.pluginId === ctx.pluginId;
      return submission?.pluginId === ctx.pluginId || mine
        ? { action: "wait", reason: "Waiting for manual release" }
        : { action: "proceed" };
    });
  },
});
```

`submission` is not persisted. Check the queued row on retry as Drafts does.
To request another attempt when a wait condition changes, also inject
`threads` and call `await ctx.threads.queue.recheck()` after activation. This schedules a queue pass,
not a forced send. See backend-events.md for ordering and rejection.
For a separately granted `thread/beforePurge`, return `{ action: "wait" }` to hold the rows
or `{ action: "proceed" }` to release the hold. Core retries on its own.
Only core can dispatch a decision. Use `ctx.once` only for one-shot decisions.

For `ctx.pluginId` and `plugin/install`, require SDK 0.6.318+.
See backend-ui-lifecycle.md for an example.

For a separate server entry function use
`const inject = ["legacy", "logger"] as const` and type its parameter as
`Context<typeof inject>`. Pass that same `inject` to `definePlugin`.
Shared services keep their normal plugin-qualified keys. Built-in tokens
are bound to the consumer, not a global plugin. They appear as `@bb/...`
in `bb plugin graph` but cannot wait on another plugin.

The `/next` path marks the entire preview. Use plain names throughout:
`ctx.on("thread/settled", handler)`, `ctx.storage.directory()`, and
`settings.set(values)` on a handle from `ctx.settings.define(...)`.
Setting descriptors use `schema`, `multiline` and `optionLabels`. Only
`ctx.legacy` uses the original API names.

For a local-only service, declare it in a type module exported by the provider. Use the actual
plugin id before the colon. Consumers import that module with `import type {}`
to load the declarations without running the provider.

```ts
// contracts.ts in bb-plugin-greeter
import type {} from "@get-bb/plugin-sdk/next";

declare module "@get-bb/plugin-sdk/next" {
  interface Services {
    "greeter:greeting": { greet(name: string): Promise<string> };
  }
}
```

```ts
// server.ts in bb-plugin-greeter
import { definePlugin } from "@get-bb/plugin-sdk/next";
import type {} from "./contracts.js";

export default definePlugin({
  apply(ctx) {
    ctx.provide("greeter:greeting", {
      async greet(name) {
        return "Hello " + name;
      },
    });
  },
});
```

```ts
// server.ts in the consumer
import { definePlugin, logger } from "@get-bb/plugin-sdk/next";
import type {} from "bb-plugin-greeter/contracts";

export default definePlugin({
  inject: { logger, greeting: "greeter:greeting" },
  async apply(ctx) {
    ctx.logger.info(await ctx.greeting.greet("world"));
    ctx.on("turn/failed", ({ threadId }) => ctx.logger.warn(threadId));
  },
});
```

Provide a nonempty record of async methods during apply. The runtime publishes
the methods only on commit. Declare a required dependency with an alias in
`inject`: bb shows a missing dependency as degraded with a waiting reason,
disposes dependent entries before their provider, and remounts them when
the service returns. Cycles are errors. For optional integrations use
`ctx.get("greeter:greeting")` at call time instead. It returns undefined when
unavailable; retained handles to retired providers reject. Do not cache them.

`ctx.settings`, `ctx.storage`, `ctx.logger` and `ctx.on` use the entry's
existing identity and event semantics. `ctx.effect(() => cleanup)` runs setup
synchronously. Return a disposer (which may be async); cleanup runs in reverse
registration order on failed load, reload, disable or shutdown. Listen to
`ctx.signal` for cancellation. Setup may overlap the old generation: defer
irreversible work to a handler or background service. Use `ctx.legacy` for
unmigrated APIs.

For a fake host, call `await testFactory(entry, doubles)(host.bb)`
from the same /next subpath. Supply doubles keyed by service name. This tests
one entry, not the runtime dependency graph.

### Thread handles

SDK 0.6.276 adds synchronous handles to the injected `threads` service.
Bind without fetching. Use handlers or workers to make requests once
the server is listening. Pass a `Thread` to a helper instead of the whole
Context. A handle is tied to this generation; persist IDs, not handles.

```ts
import type { Thread, Threads } from "@get-bb/plugin-sdk/next";

async function dispatch(threads: Threads, id: string, signal: AbortSignal) {
  const thread = threads.byId(id);
  const info = await thread.get({ signal });
  if (info.archivedAt !== null) return;
  await thread.send("Please continue", { mode: "steer-if-active" });
  await thread.wait({ status: "idle", timeoutMs: 60_000, signal });
  return thread.output({ signal });
}

async function follow(thread: Thread, afterSeq: number, signal: AbortSignal) {
  for await (const event of thread.events.follow({ afterSeq, signal })) {
    console.log(event.seq, event.type);
  }
}
```

- Collection: `list({ limit })`, `listRunning()`, `search(query)`, `count()`,
  `resolveMentions`, `import`, `metadata.list({ threadIds })` and batched
  `relationships.ancestors`, `descendants` and `cascade`. `threads.spawn(options)`
  and `thread.fork(options?)` return a `CreatedThread` with `initial`, the
  creation response. A later `get()` reads current state.
- Commands: `send(input, options?)` accepts text or structured parts
  (`ThreadInput`). `SendOptions.mode` defaults to auto. Check delivery;
  waiting for idle alone does not prove a queued message was processed.
  `retry(options?)`, `stop()`, `update(patch)`, `archive()`, `pin()`,
  `markRead()` and their inverses act on one ID. Archive already includes
  the SDK's cascade behavior. Deletion requires explicit child confirmation.
- `messages.get(seq)` reads history; `messages.edit(operationId, input)`
  uses an operation ID, not an event sequence. `output()` returns text or null.
  Use `timeline.list()`, `outline()` and `turnSummary(options)` for display rows.
- `thread.queue.list()` reads one thread's queue. Use `add(input)`,
  `update(id, patch)` with expectedUpdatedAt, `send(id)`, `cancel(id)` and
  edit holds. Interactions use `interactions.respond(id, value)` or
  `resolve(id, resolution)`. Metadata defaults to the caller's plugin ID.
  See also `storage`, `environments`, `relationships` and provider `tasks`.
- `events.follow` reads ascending pages, then waits for append notifications.
  Save the last processed sequence for resume. Stop by breaking the loop,
  aborting the signal or unloading. Cancellation rejects pending reads;
  submitted commands are not reversed. Use `events.wait(type, options?)`
  for one long poll and `ctx.on` for system lifecycle events.

## Threads and queued messages

SDK 0.6.275 adds the server `threads` token. Inject it at setup;
call it in handlers or workers once the server is listening. It uses
the same plugin identity and requests as `bb.sdk.threads`. The original
retry and workspace queue methods remain available.

```ts
import {
  definePlugin,
  threads,
  type ThreadQueue,
} from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: { threads },
  apply(ctx) {
    ctx.on("turn/failed", async (event) => {
      if (
        event.attemptNumber !== 1 ||
        event.errorInfo?.category !== "overloaded"
      )
        return;
      await ctx.threads.retry(event.threadId, {
        turnRequestId: event.requestId,
        sendAt: Date.now() + 60_000,
        reason: "Provider overloaded",
      });
    });
  },
});

export async function manageRetry(
  queue: ThreadQueue,
  threadId: string,
  action: "send" | "cancel",
) {
  const rows = await queue.list({ threadId });
  const pending = rows.find((row) => row.payload.kind === "retry");
  if (!pending) return;
  if (action === "cancel") return queue.cancel(pending);
  return queue.send(pending);
}
```

- `threads.retry(threadId, options?)` retries the latest failed turn.
  `RetryOptions` accepts `turnRequestId` (reject a stale decision),
  `sendAt` (epoch milliseconds) and `reason`. Omit `sendAt` to attempt
  now. Check `result.delivery` for `"sent"` or `"queued"`; only the
  queued result has `queuedMessageId`. Bound retries in your own policy.
- `threads.queue.list(filters?)` returns `QueueRow[]` for the workspace.
  Filter by `threadId` or `waitHolder` (`plugin:<id>`), or both. Pass
  `signal` to cancel a read. Unloading the entry also cancels it.
- `threads.queue.send(row, mode?)` attempts delivery now. `QueueSendMode`
  is `"auto"` (default) or `"steer"`. Check `delivery`: a row may stay
  queued. `threads.queue.cancel(row)` deletes a pending row without sending.
  Both accept a full row or a `QueueTarget` with just `{ threadId, id }`.

A queue can change between listing and acting. Handle a rejected command;
do not automatically replay it. A retired `Threads` handle rejects new
operations. Cancellation does not undo submitted commands. Inject `legacy`
separately if you need other SDK methods.

### Background work

From SDK 0.6.274, inject `background` from `@get-bb/plugin-sdk/next`.
Register during `apply`. Use `ctx.effect` for resources shared by the
whole activation and `run.effect` for resources owned by one attempt.

```ts
import {
  background,
  definePlugin,
  logger,
  storage,
} from "@get-bb/plugin-sdk/next";

export default definePlugin({
  inject: { background, logger, storage },
  apply(ctx) {
    ctx.background.service("monitor", async (run) => {
      run.effect(() => {
        ctx.logger.info("monitor started");
        return () => ctx.logger.info("monitor stopped");
      });
      while (!run.signal.aborted) {
        const keys = await ctx.storage.kv.list("pending:");
        ctx.logger.info(`Pending: ${keys.length}`);
        await run.sleep(30_000);
      }
    });
    ctx.background.schedule("daily", "0 8 * * *", async (run) => {
      const keys = await ctx.storage.kv.list("pending:");
      if (!run.signal.aborted) ctx.logger.info(`Daily count: ${keys.length}`);
    });
  },
});
```

Workers start after successful activation. A crash triggers the existing
backoff policy with a fresh `BackgroundRun` each time. A normal return
ends the worker. A schedule uses the existing durable, non-overlapping
cron runner (server-local time). Keep its name and expression stable
across reloads to preserve the next due time. See `bb plugin list`.

Pass `run.signal` to cancellable I/O. `run.sleep(ms)` resolves on timeout
or cancellation; `run.sleep()` waits only for cancellation. Cancellation
is cooperative: return promptly rather than starting another iteration.
The signal aborts on cancellation, failure or return. Synchronous setup
returns a disposer; disposers run in reverse order and are awaited before
the attempt settles. A callback failure takes precedence over cleanup
errors. In a fake host use `harness.runService(name)` (abort the returned
controller and await `done`) or `await harness.runSchedule(name)`.

### Declared services and remote namespaces

SDK 0.6.269 adds a shared declaration for a local service and the subset
of methods callable over RPC. No decorators or code generation are required.
For observable `state` reads and scoped refresh (SDK 0.6.311+), see
[client services](client-context.md).
Keep this file safe to import from any runtime: no server entry or Node code.
The Next starter uses Valibot. Install it in `dependencies` for bundled
entries. Zod 4 and other Standard Schema v1 validators still work.

```ts
// contract.ts
import { defineService, local, remote } from "@get-bb/plugin-sdk/next";
import * as v from "valibot";

export const notes = defineService("notes:store", {
  count: remote({ input: v.null(), output: v.number() }),
  read: remote({
    method: "v1.getNote",
    input: v.object({ id: v.string() }),
    output: v.nullable(v.string()),
  }),
  reset: local<() => Promise<void>>(),
});
```

```ts
// server.ts, plugin id notes
import { definePlugin } from "@get-bb/plugin-sdk/next";
import { notes } from "./contract.js";

export default definePlugin({
  apply(ctx) {
    const values = new Map<string, string>();
    ctx.provide(notes, {
      async count() {
        return values.size;
      },
      async read({ id }, call) {
        call.signal.throwIfAborted();
        return values.get(id) ?? null;
      },
      async reset() {
        values.clear();
      },
    });
  },
});
```

SDK 0.6.320+: For state use `watch({input, refresh, signal})` (keyed: `key` instead).
Subscribe synchronously; return cleanup. `refresh()` rereads this input or key.
`ctx.get(notes)` is one lookup. SDK 0.6.319+: `ctx.inject([notes], child => { ... })` follows
local providers. Synchronous setup can return cleanup. The child gets only
declared services, on/once and signal. The parent stays up. Call the returned stop to detach.

Use `inject: { notes }` for a required local service on the server and
for its projected methods in the app. Both use `ctx.notes`. Alias to avoid
collisions. The app gets only `count` and `read`; no discovery is needed.

```ts
import { definePlugin } from "@get-bb/plugin-sdk/next";
import { notes } from "./contract.js";

export default definePlugin({
  runtime: "app",
  inject: { notebook: notes },
  apply(ctx) {
    ctx.effect("log-count", async () => {
      console.log(await ctx.notebook.count());
      return () => {};
    });
  },
});
```

- The endpoint defaults to `store.count` on plugin `notes`. Use `method`
  for stable existing RPC names. Only mark methods intended for RPC:
  `discoverable` (a service option, false by default) controls listing,
  not access. An unlisted endpoint is still callable. Local services never
  implicitly become remote. Aliases cannot replace connect, host or discover.
- To list Valibot methods with `bb plugin rpc list`, set `discoverable: true`
  and require `engines.bbPluginSdk` of at least 0.6.270. The server and
  fake host convert synchronous Valibot schemas to JSON Schema at registration.
  No converter import is needed in the plugin. Use only JSON Schema-compatible
  actions: a custom check that cannot be represented prevents publication.
  Ordinary, unlisted methods do not need this conversion.
- Use JSON-safe Standard Schemas. Validators run on both sides; keep
  output schemas stable on the wire, without non-idempotent transforms.
  For null inputs call with no args or pass null before `{ signal }`.
  Handlers receive validated input and a `ServiceCall`; narrow with
  `call.kind === "remote"` to read the host's caller and user.
- RPC clients are scoped to the entry, not required local graph edges.
  Unavailable providers fail at call time. Retained clients stop working
  when the consumer unloads. In an app, call from a component or effect,
  not during collection. Pass a narrower signal for component cleanup.
- Use `ServiceClient<typeof notes>` for the remote interface and
  `ServiceInstance<typeof notes>` for local access. Test transport through
  `loadPluginApp(entry, { remote: { signal, call } })` and use the fake
  host's RPC harness to exercise server validation and discovery.
- See Keep Awake's configuration for a shared server/app declaration and
  Provider Retry for a private reader alongside an existing wire endpoint.
  Use the following explicit discovery API for dynamic provider sets.

### Typed remote calls

SDK `>=0.6.321`: use `defineService` for local injection and explicit RPC.
For unknown providers, omit the owner. This makes a discovery-only
contract. Default wire names here are `provider-usage.v1.listResources`
and `provider-usage.v1.getResource`. Set `method` to override one.

```ts
import { defineService, remote, type Context } from "@get-bb/plugin-sdk/next";
import { list, get } from "./schemas.js";

const usage = defineService("provider-usage.v1", {
  listResources: remote(list),
  getResource: remote(get),
});

async function inventories(ctx: Context, signal: AbortSignal) {
  const sources = await ctx.discover(usage, { by: "listResources", signal });
  return Promise.allSettled(
    sources.map(async (source) => ({
      id: source.pluginId,
      name: source.displayName,
      inventory: await source.listResources({}, { signal }),
    })),
  );
}
```

With one projected method, use `ctx.discover(service)`. Discovery matches
that wire name across owners (including V1) and exposes no local methods.
Call follow-ups on the same client. Other methods can fail; handle
individual failures and rediscover on refresh. For a known owner,
`ctx.remote.connect(notes).read(input, { signal })` skips discovery.
It does not add a local dependency. No automatic RPC fallback.
`pluginId`, `displayName` and `then` are reserved on clients.

Calls use the entry's existing SDK and caller identity. Pass JSON input (null
when omitted). The client checks it but sends the original wire shape, not
the schema's transformed value. It validates the response against its own
schema. A caller signal cancels one operation; disposal cancels all of them.
There are no implicit retries or provider selection.

For existing V1 app hooks pass `{ contract, method, pluginId, keys }`
directly to `experimental_useRpcKeyedQuery`. Use state for new observed reads.

## Host Context preview

With SDK `>=0.6.265`, opt in separately on the server and the machine.
Share the ordinary host RPC contract (see [bb.hosts](backend-foundation.md#bbhosts)). This uses
the existing worker artifact and daemon transport. It is not a registry of
other plugins' workers. Bundle the SDK subpath as a runtime dependency for
independently installed plugins.

```ts
// host.ts
import { definePlugin } from "@get-bb/plugin-sdk/next";
import { hostContract, hostSignals } from "./contract.js";

export default definePlugin({
  runtime: "host",
  contract: hostContract,
  signals: hostSignals,
  apply(ctx) {
    ctx.effect(() => () => closeChildren());
    return {
      async setEnabled({ enabled }, call) {
        await setEnabled(enabled, call.signal);
        await call.emitSignal("changed", { reason: "setting-applied" });
        return { enabled };
      },
    };
  },
});
```

The worker calls `apply` synchronously on its first validated request.
Return a handler for each method. With `inject: { paths }`, `ctx.paths` contains the plugin data
directory and worker temp directory. `ctx.signal` lasts for the worker
generation, not the request. `ctx.effect` registers cleanup in reverse
order. If setup throws, cleanup runs and that worker cannot be used again;
a new worker generation starts fresh. Put retryable work in handlers.

Use `call.signal` for cancellable work. Only acquire a `call.retainWorker()`
lease during an active call. Keep the lease while background work needs
the worker, then call `lease.dispose()` both on early stop and in cleanup.
Active calls and `call.watch` already retain the worker. Only with
`inject: { legacy }` does `call.legacy` expose the original host call
context. Never capture that context in worker setup.

```ts
// In the server entry's apply(ctx)
const host = ctx.remote.host(hostContract, hostSignals);
ctx.effect(() => host.onWorkerExit(({ hostId }) => scheduleRetry(hostId)));
ctx.effect(() => host.onSignal("changed", ({ payload }) => refresh(payload)));

// In a registered handler or background service, after activation:
await host.setEnabled({ enabled: true }, { hostId, signal, timeoutMs: 5000 });
```

Binding starts no process and does not indicate that a machine is online.
Each method requires a host id. The caller's signal and entry lifetime
both cancel calls. `then`, `onSignal` and `onWorkerExit` are reserved on
this client. Existing host clients, handlers and the host test harness
continue to work; neither entry requires the other to migrate.

## Agent configuration (SDK 0.6.282)

Inject agents on the server. Use ctx.agents.configure(session => ({ skills: [...] })) for per-session tools, skills and instructions, and ctx.agents.instructions(({ projectId }) => text) for dynamic instructions. Register each once; return null for no dynamic text.

Both callbacks are synchronous. Read settings during activation and keep the local snapshot up to date with `onChange`. Only select skills bundled with your plugin. The session supplies this plugin's metadata, not another plugin's.

## Typed agent tools (SDK 0.6.283)

Register ctx.agents.tool({ name, description, input, execute }) on the server. Use a Valibot object or another Standard Schema v1 validator with input JSON Schema export. The handler gets validated output and a call signal scoped to invocation and plugin lifetime.

```ts
ctx.agents.tool({
  name: "note",
  description: "Read a project note",
  input: v.object({ title: v.string() }),
  execute: ({ title }, call) => readNote(call.projectId, title, call.signal),
});
```

## Dynamic agent tools and MCP (SDK 0.6.284)

Use ctx.agents.toolSource({ list, execute }) to list tools synchronously per session. Treat dynamic input as unknown and validate it when executing. Use ctx.agents.mcpServers(session => servers) for MCP contributions. Return null to opt out.
