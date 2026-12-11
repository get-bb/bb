# Backend foundation

## Server Context preview

Keep the existing factory, or opt just `bb.server` into the preview. Install
`@get-bb/plugin-sdk` in your plugin and set `engines.bbPluginSdk` to
`>=0.6.263` or your newer minimum. The build bundles the /next helper.
App and host entries do not change. This is a server-local API, not an RPC
transport or an install dependency.

The `/next` path marks the entire preview. Use plain names throughout:
`ctx.on("thread.settled", handler)`, `ctx.storage.directory()`, and
`settings.set(values)` on a handle from `ctx.settings.define(...)`.
Setting descriptors use `schema`, `multiline` and `optionLabels`. Only
`ctx.legacy` uses the original API names.

Declare the service in a type module exported by the provider. Use the actual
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
import { definePlugin } from "@get-bb/plugin-sdk/next";
import type {} from "bb-plugin-greeter/contracts";

export default definePlugin({
  inject: { greeting: "greeter:greeting" },
  async apply(ctx) {
    ctx.logger.info(await ctx.greeting.greet("world"));
    ctx.on("turn.failed", ({ threadId }) => ctx.logger.warn(threadId));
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
unmigrated APIs, including RPC, CLI and background registration.

For a fake host, call `await testFactory(entry, doubles)(host.bb)`
from the same /next subpath. Supply doubles keyed by service name. This tests
one entry, not the runtime dependency graph.

### Typed remote calls

With SDK `>=0.6.264`, use `defineRemote` from `@get-bb/plugin-sdk/next` on
an ordinary `defineRpcContract`. Keep the schemas in an independent module
with no plugin entry or host imports. Map convenient names to **existing**
wire names. The same contract still works with legacy `bb.rpc.register`.

```ts
import { defineRemote, type Context } from "@get-bb/plugin-sdk/next";
import { usageSourceRpcContract } from "./usage-source-contract.js";

const usage = defineRemote(usageSourceRpcContract, {
  listResources: "provider-usage.v1.listResources",
  getResource: "provider-usage.v1.getResource",
});

async function list(ctx: Context, signal: AbortSignal) {
  const sources = await ctx.remote.discover(usage, "listResources", { signal });
  return Promise.allSettled(
    sources.map(async (source) => ({
      id: source.pluginId,
      name: source.displayName,
      inventory: await source.listResources({}, { signal }),
    })),
  );
}
```

For a known id, `ctx.remote.connect(pluginId, usage).getResource(input, { signal })`
doesn't need discovery. Discovery lists only plugins publishing the requested
method. It doesn't pin a provider or guarantee its other methods. Handle
individual failures and rediscover on refresh. Neither operation exposes a
local service. Only explicit RPC registration publishes a handler. The names
`pluginId`, `displayName` and `then` are reserved on clients.

Calls use the entry's existing SDK and caller identity. Pass JSON input (null
when omitted). The client checks it but sends the original wire shape, not
the schema's transformed value. It validates the response against its own
schema. A caller signal cancels one operation; disposal cancels all of them.
There are no implicit retries or provider selection.

For reactive app reads, spread the descriptor into the existing query hook,
e.g. `experimental_useRpcKeyedQuery({ ...gitRemote.status, pluginId, keys })`.
This preserves the original contract, tags, watches and shared keyed cache.
The descriptor does not require a server Context on either side.

### Host Context preview

With SDK `>=0.6.265`, opt in separately on the server and the machine.
Share the ordinary host RPC contract (see **bb.hosts** below). This uses
the existing worker artifact and daemon transport. It is not a registry of
other plugins' workers. Bundle the SDK subpath as a runtime dependency for
independently installed plugins.

```ts
// host.ts
import { defineHostPlugin } from "@get-bb/plugin-sdk/next";
import { hostContract, hostSignals } from "./contract.js";

export default defineHostPlugin({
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
Return a handler for each method. `ctx.paths` contains the plugin data
directory and worker temp directory. `ctx.signal` lasts for the worker
generation, not the request. `ctx.effect` registers cleanup in reverse
order. If setup throws, cleanup runs and that worker cannot be used again;
a new worker generation starts fresh. Put retryable work in handlers.

Use `call.signal` for cancellable work. Only acquire a `call.retainWorker()`
lease during an active call. Keep the lease while background work needs
the worker, then call `lease.dispose()` both on early stop and in cleanup.
Active calls and `call.watch` already retain the worker. `call.legacy`
exposes the original host call context.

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

## The backend factory

```ts
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default async function plugin(bb: BbPluginApi) {
  // Register surfaces here. Load-safe: settings, storage, http, rpc,
  // realtime, background, cli, agents, ui, events, status, onDispose.
  // bb.sdk works here in the real server, but prefer it in handlers/services
  // (bind-gated — see backend-sdk.md).
}
```

The factory runs at load/reload/enable (time-boxed 30s). A throwing initial
factory puts the plugin in `error` status with the message as the detail; a
throwing reload candidate leaves the prior registration set running and
reports the reload failure in its detail. `bb.pluginId` is the plugin's own id.

The complete top-level factory API, by reference:

- this file: `pluginId`, `log`, `settings`, `storage`, `server`, `hosts`
- backend-sdk.md: `sdk`
- backend-events.md: `events`, `experimental_hooks`,
  `experimental_environments`, `http`, `rpc`, `realtime`, `background`
- backend-machines.md: `experimental_machines`, `experimental_serverAccess`
- backend-cli-agents.md: `cli`, `agents`, `experimental_aiServices`, and
  `ui.requestInput`
- providers.md: `providers`
- backend-ui-lifecycle.md: `ui`, `status`, `onDispose`, `onInstall`

Keyed registrations must be unique within one factory execution: duplicate
settings, routes, rpc methods, services, schedules, CLI registrations, tools,
instruction providers or mention providers are rejected.
Listeners are different: `bb.events.on`, settings `onChange`, `onDispose`, and
`onInstall` are additive, so registering multiple listeners is supported.

### bb.log

`bb.log.debug|info|warn|error(message: string)` — goes to the server log
(prefixed `[plugin:<id>]`) and to the per-plugin JSONL file behind
`bb plugin logs <id> [-n N] [-f]`. The same file records bb's own lines
about the plugin: load and reload failures (a factory throw included),
`onInstall`, handler, hook, RPC and CLI throws, service crashes, a throwing
`contributeInstructions` or `deriveProviderOptions`, and each host worker's
stdout, stderr and unexpected exit. Lines for a thrown error carry its
`stack`.

### bb.settings

`bb.settings.define(descriptors)` declares settings descriptors (rendered
in Settings → Installed plugins and editable via `bb plugin config <id> set <key>
<value>`). Five descriptor types:

```ts
import { z } from "zod";

const settings = bb.settings.define({
  apiKey: { type: "string", label: "API key", secret: true }, // 0600 file, never in db or frontend
  teamKey: { type: "string", label: "Team", default: "" },
  // Multi-line editor (JSON, lists); the value is still a string the plugin
  // parses itself. Cannot be combined with `secret`.
  agents: {
    type: "string",
    label: "Agents",
    experimental_multiline: true,
    experimental_schema: z.string().refine((value) => {
      try {
        return Array.isArray(JSON.parse(value));
      } catch {
        return false;
      }
    }, "Agents must be a valid JSON array"),
    default: "[]",
  },
  retries: {
    type: "number",
    label: "Retries",
    experimental_schema: z.number().int().min(1).max(5),
    default: 3,
  },
  notes: {
    type: "string",
    label: "Notes",
    experimental_schema: z
      .string()
      .max(4096, "Notes must be at most 4096 characters"),
    default: "",
  },
  mode: {
    type: "select",
    label: "Mode",
    options: ["fast", "slow"],
    experimental_optionLabels: { fast: "Fast (default)" }, // display only
    default: "fast",
  },
  verbose: { type: "boolean", label: "Verbose", default: false },
  project: { type: "project", label: "Project" }, // project picker, stores a proj_* id
});
const { apiKey, teamKey } = await settings.get(); // load-safe; re-read inside handlers for freshness
await settings.experimental_set({ teamKey: "ENG" });
settings.onChange((next, prev) => {
  /* fires after effective values change */
});
```

Typing rule: a descriptor **with** `default` yields a non-optional value
from `get()`; without one the value is `string | number | boolean | undefined`
— so give non-secrets defaults and handle missing secrets explicitly. Number
descriptors accept finite numbers and render a numeric input; use
`experimental_schema` for integer and range constraints.
`experimental_optionLabels` maps select option values to display labels;
stored values, defaults, `get()`, and `bb plugin config` keep using the option
values, and a label keyed by anything outside `options` is refused.

`experimental_schema` accepts a synchronous, non-transforming Standard Schema
validator; Zod schemas qualify. It runs on the server for settings-page
autosaves, `bb plugin config`, `experimental_set`, and fake-host writes. The
first validation issue is shown beneath the field, and the schema is not sent
to the browser. `experimental_set` accepts only the fields defined by that
handle, accepts `null` to unset one, fires `onChange`, and returns the handle's
effective values.

Saving settings does not reload a healthy or degraded plugin; its `onChange`
listeners receive the new values. A save retries the load of a plugin in
`needs-configuration`. Use `bb plugin reload <id>` only when the change or
plugin requires it.

### bb.storage

- `bb.storage.kv` — namespaced JSON key-value rows in bb.db:
  `get<T>(key)`, `set(key, value)`, `delete(key)`, `list(prefix?)`. Values
  are capped at **256KB each** — kv is for cursors, links, and small state;
  caches and datasets go in the plugin database.
- `bb.storage.database()` — the plugin's own better-sqlite3 database at
  `<dataDir>/plugins/<id>/data.db` (WAL, busy_timeout 5000). New files use
  incremental auto_vacuum; run `PRAGMA incremental_vacuum` to return freed
  pages, since bb never runs a full VACUUM on it. Handles are host-tracked
  and closed on reload; a closed handle throws.
- `bb.storage.migrate(db, statements)` — statement index = migration id;
  unapplied statements run in one transaction. **Append-only**: never
  reorder or edit shipped statements, only push new ones.
- `bb.storage.experimental_directory()` — the plugin's own directory for
  files, `<dataDir>/plugins/<id>/files`, created (mode 0700) on each call if
  missing. Use it for files that don't fit kv or SQLite: credentials, caches,
  exports, downloaded binaries. bb snapshots it with `data.db` before a git:
  or npm: update, restores it on rollback, and deletes it on uninstall.

```ts
const db = bb.storage.database();
bb.storage.migrate(db, [
  `CREATE TABLE IF NOT EXISTS issues (id TEXT PRIMARY KEY, title TEXT NOT NULL)`,
]);
```

### bb.server

Read-only facts about the running server. `bb.server.loopbackBaseUrl` is the
server's own loopback base URL (e.g. `http://127.0.0.1:38886`), which serves
the SPA + `/api` + `/ws` — for plugins that proxy or relay traffic back to
the server itself. **Bind-gated** like `bb.sdk`: reading it before the server is
listening throws, so prefer reading it from handlers, services, and timers.
`bb.server.experimental_appUrl` gives the operator-configured public app URL,
or `null` when `BB_APP_URL` is empty. It is not bind-gated.
`bb.server.experimental_dataDir` gives the exact server data directory. It is
read-only: use it to migrate off files bb used to manage, or to compare
paths. Never write under it; a plugin's own files go in
`bb.storage.experimental_directory()`.

### bb.hosts

For a plugin with a singular `bb.host` entry, define one runtime contract
shared by the server and host modules:

```ts
// contract.ts
import {
  defineRpcContract,
  type ExperimentalHostSignals,
} from "@get-bb/plugin-sdk";
import { z } from "zod";

export const hostContract = defineRpcContract({
  setEnabled: {
    input: z.object({ enabled: z.boolean() }).strict(),
    output: z.object({ enabled: z.boolean() }).strict(),
  },
});

export const hostSignals = {
  changed: {
    payload: z.object({ reason: z.string() }).strict(),
  },
} satisfies ExperimentalHostSignals;
```

The host entry default-exports its implementation:

```ts
// host.ts
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract, hostSignals } from "./contract.js";

export default experimental_defineHostEntry({
  contract: hostContract,
  experimental_signals: hostSignals,
  handlers: {
    setEnabled: async ({ enabled }, context) => {
      await setEnabled(enabled, context.signal);
      await context.experimental_emitSignal("changed", {
        reason: "setting-applied",
      });
      return { enabled };
    },
  },
  dispose: async () => closeChildren(),
});
```

`experimental_defineHostEntry` adds the required `experimental_apiVersion: 1`.
Do not construct the entry object without this helper.

A host entry that deletes a directory it owns should first call
`experimental_killProcessesWithCwdUnder({ directories: [directory] })` from
`@get-bb/plugin-sdk/host`, which SIGTERMs every process whose working
directory is at or under any listed directory and SIGKILLs what survives the
grace. Each call lists process working directories once, so pass a whole batch
in one call rather than looping. Removing a
folder out from under a running process otherwise leaves it alive.

The server factory calls only its own host entry:

```ts
const host = bb.hosts.experimental_client({
  contract: hostContract,
  experimental_signals: hostSignals,
});
const result = await host.call(
  "setEnabled",
  { enabled: true },
  { hostId, signal },
);
const unsubscribeWorkerExit = host.experimental_onWorkerExit(({ hostId }) => {
  // Reassert durable desired state; the next call starts a fresh worker.
});
const unsubscribeChanged = host.experimental_onSignal(
  "changed",
  ({ hostId, payload }) => {
    // Invalidate or reread server state for this host.
  },
);
```

Mark a contract method `experimental_retryable: true` when it only reads and is
safe to run twice. If the daemon's response is lost, bb cancels the call and
sends it once more, the retry core uses for its own read-only daemon commands.
Leave it off for anything that changes state.

Create the client and register signal handlers in the factory, but call host
methods only after registration completes — from an RPC/event handler,
background service, or timer. Candidate-time calls are rejected because that
generation is not active or fetchable yet.

`context.signal` aborts one call. `context.lifecycle.signal` aborts the whole
worker process on idle eviction, reload, disable, uninstall, or daemon
shutdown. Close timers, sockets, and child processes from the lifecycle signal
and `dispose`.
`context.experimental_paths.dataDir` is persistent and scoped to this plugin on
the targeted daemon; `tempDir` is deleted with the worker process.
`context.experimental_watch(options, listener)` uses the daemon's native file
watcher. Deliveries are coalesced and serialized while the listener is busy;
on `rescan-required`, reread current state instead of trusting prior events.
Subscriptions are disposed with the worker and can also be disposed directly.
Active calls and native watches automatically keep the worker running. For
independent background work, acquire a lease during a handler with
`context.experimental_retainWorker()` and dispose it when that work stops.
Lease disposal is idempotent.

Host signals are schema-validated, private to the plugin that owns the host
entry, and ephemeral. Use them as invalidations or progress notifications, not
as durable state; the server callback receives the authenticated `hostId`.
Calls target only an explicit enrolled host. If a method operates on
an environment or directory, resolve it with `bb.sdk` and put the needed id or
absolute path in that method's typed input. Core does not infer an environment,
cwd, or lock for host RPC.

The worker is lazy and reusable. After five minutes with no active call,
native watch, or retained lease, the daemon gracefully stops it; a later call
starts it again. A crash fails in-flight calls, emits
`experimental_onWorkerExit` to the active server generation, and a later call
starts a fresh worker. Idle stops, graceful reload, disable, uninstall, and
daemon shutdown do not emit it. The event is ephemeral, so long-lived plugins
must also reconcile when their target host reconnects. Host code receives the
normalized user `PATH` without daemon-owned `BB_*` variables.

Host limits protect the daemon:

- A worker starts within 10 seconds and stops after five idle minutes.
- One plugin can have 256 active calls and 32 MiB of active call input.
- Each host RPC input can contain at most 32 MiB of JSON; output is limited to 8 MiB.
- A call uses a 30-second default timeout and a five-second cancellation grace.
- A worker can have 256 watches and 4,096 ignore entries per watch.
- A watch path can contain 16 KiB; a watch batch can contain 1 MiB.
- A watch batch can contain 4,096 changed paths.
- The debounce range is 10–5,000 ms; the maximum wait is 30 seconds.
- The host artifact can contain at most 256 MiB.
- The host dispose hook has five seconds to finish.

These worker, idle-eviction, retention, and call-timeout rules cover host RPC
only. A provider bridge exported from the same artifact runs in its own
process with its own lifecycle (see providers.md).

Host production code may import public `@get-bb/plugin-sdk` entrypoints, Node
APIs, and ordinary third-party dependencies. It must not import private
monorepo packages such as `@bb/domain`, `@bb/host-workspace`, or any other
`@bb/*` package; the host artifact build rejects those imports anywhere in its
dependency graph, including type-only imports and relative paths that resolve
into a private package. Keep shared contract types plugin-local and validate
them at the RPC boundary.

Where `@get-bb/plugin-sdk` goes in `package.json` depends on what the host
entry imports. A host entry that uses only the root helpers
(`experimental_defineHostEntry`, `defineRpcContract`,
`PLUGIN_CLI_OUTPUT_MAX_BYTES`) keeps the SDK in exact `devDependencies`: the
host builder stubs those helpers and bundles them into the self-contained
artifact, including for managed Git installs, which run
`npm install --omit=dev`. A host entry that imports
`@get-bb/plugin-sdk/provider-bridge` or a
published `@get-bb/plugin-sdk/host` contract such as
`experimental_nativeRootsHostContract` is bundled from the plugin's own SDK
install, so that plugin lists the SDK under `dependencies`. Every provider
plugin does this. A server entry is the same: bb provides only the bare
`@get-bb/plugin-sdk` at load time, so a runtime import of any SDK subpath
needs the SDK under `dependencies`. `bb plugin types` reads the entries'
imports and keeps or moves the SDK to the right field, and `--check` fails
when it is in the wrong one. Either way the daemon never resolves the SDK or private BB
packages from the plugin at runtime.

Pure JavaScript dependencies are bundled, and host code may use Node APIs
such as `child_process`, `fs`, and `fetch`. For external tools, probe or
invoke them on `PATH`. bb provides no privileged package installer; a plugin
that invokes a system installer owns user consent, elevation,
platform-specific behavior, and recovery.

The rest of `bb.hosts` controls shared loopback port exposure. Use
`bb.hosts.declareSharedPorts(hostId, ports)` to replace this plugin's
desired loopback port set for one host. `ports` contains integers from 1–65535;
the server deduplicates and sorts them, owns the generation, and delivers the
resulting set to the daemon. If an enrolled host is offline, the declaration
stays dormant on the server and is delivered when a credentialed daemon
session reconnects. The call fails with an actionable error if the host has no
bb connect machine enrollment or its connected daemon reports that the local
machine credential is missing.

Call `await bb.hosts.ensureSharedPortTunnel(hostId)` to lazily assign and read
the host's `{ label, baseDomain }` for constructing public URLs. The enrolled
daemon derives both from its trusted gate; plugins cannot choose a domain or
send tunnel identity toward a credential-bearing daemon connection.

Declarations are load-scoped: reload, disable, or shutdown clears them after
the plugin's own dispose hooks run. Plugins do not receive daemon streaming or
socket primitives; use bounded calls, pagination, and host signals.

```ts
const tunnel = await bb.hosts.ensureSharedPortTunnel(hostId);
bb.hosts.declareSharedPorts(hostId, [3000, 4173]);
const url = `https://${tunnel.label}--3000.${tunnel.baseDomain}`;
```
