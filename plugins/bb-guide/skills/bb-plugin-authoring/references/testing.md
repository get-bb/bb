# Plugin testing and gotchas

## Testing a plugin

### Unit tests with `@get-bb/plugin-sdk/testing`

`@get-bb/plugin-sdk/testing` is the official framework-independent harness for
workspace and standalone plugins. The examples use Vitest. The packed package
ships runtime JavaScript and portable
declarations for all three testing entrypoints. A current scaffold already declares
`@get-bb/plugin-sdk` as an exact devDependency, so the harness is on disk after
`npm install`; an older plugin that still vendors `types/` must add that
devDependency (or run `bb plugin migrate`) before tests can import the harness.
Either way, install its optional peers too: `better-sqlite3` for backend tests,
and React, React DOM, and Testing Library for frontend tests. Add jsdom as a
test-runner development dependency.

Point Vitest's `globalSetup` at `@get-bb/plugin-sdk/testing/vitest-global-setup`
so test temp files are removed when the run ends:

```ts
// vitest.config.ts
export default defineConfig({
  test: { globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"] },
});
```

It points `TMPDIR`, `TEMP` and `TMP` at a `bb-vt-*` sandbox for the run,
gives Git an empty global config inside it, and deletes the sandbox at
teardown, in Vitest's main process. A fake host creates its
`bb-fake-plugin-host-*` directory on the first `bb.storage.database()` or
`experimental_directory()` call, and `harness.lifecycle.dispose()` removes it.
Without the sandbox, every host that opened storage and was never disposed
leaves its directory behind. Code that runs outside Vitest can call the named
`experimental_sandboxTempDir({ beforeRemove })` export, which returns the async
teardown.

The fake plugin host's `bb` satisfies `BbPluginApi` with host-faithful
semantics: real better-sqlite3 temporary storage (never mock the db), the kv
256KB cap, schema-RPC validation/error/strict-JSON behavior, additive events,
keyed registration failures, atomic reload, conditional agent configuration,
request input, typed host-call validation/signal delivery, and `threads.spawn`
and `threads.fork` plugin attribution.

Backend (`server.ts`) — `createFakePluginHost()`:

```ts
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

const { bb, harness } = createFakePluginHost({
  pluginId: "my-plugin",
  settings: { apiToken: "tok" }, // pre-seeded stored values (secrets included)
  sdk: { threads: { spawn: async () => ({ id: "th_1" }) } },
  experimental_callHostRpc: async ({ method, input, hostId, signal }) => {
    return { ok: true }; // validated against the method's output schema
  },
});
await plugin(bb);

const body = JSON.stringify({ event: "test" });
await harness.behavior.callRpc("list", { q: "x" }); // JSON round-trip like the wire
await harness.behavior.fetchHttp("POST", "/events", {
  experimental_caller: { kind: "machine", hostId: "host-test" },
  body,
  headers: { "content-type": "application/json" },
});
const socket = await harness.behavior.experimental_openWebSocket("/v1/echo");
await socket.receive("hello");
socket.sent;
await socket.close();
await harness.behavior.runCli(["search", "x"]); // { exitCode, stdout, stderr }
const svc = harness.behavior.runService("watcher"); // start now; svc.controller.abort(); await svc.done
await harness.behavior.runSchedule("sync"); // no timers, no cron sweep
await harness.behavior.setSettings({ apiToken: "next" }); // validates + fires onChange like a host save
await harness.behavior.resolveAgentConfiguration(
  makePluginAgentConfigurationContext(),
);
await harness.behavior.emitThreadEvent("thread.idle", {
  thread: makeThreadResponse({ id: "th_1" }), // complete ThreadResponse fixture
  lastAssistantText: "done",
});
await harness.behavior.callAgentTool("lookup_doc", { query: "x" }); // parse (zod) + execute
await harness.behavior.experimental_emitHostSignal("host-test", "changed", {
  reason: "test",
});
await harness.behavior.experimental_emitHostWorkerExit("host-test");
await harness.lifecycle.dispose(); // abort services, hooks LIFO, close database; stale bb throws
```

The exported `makePluginAgentConfigurationContext`,
`makeMessageDispatchHookContext`, `makeHostResponse`, `makeThreadResponse`,
`makeQueueEntry`, and `makeTurnFailedEvent` fixtures return complete
deterministic SDK objects with partial overrides, including nested context
members. Use them in behavioral tests so a new required contract field changes
one shared default. Keep schema, serialization, and command-output fixtures
explicit when their exact complete shape is the assertion.
`experimental_makePanelController(overrides?)` builds the
`panel` for a command, thread action or message action called
directly: every method declines and `getTabs()` reports a closed, empty panel
except the ones you pass, such as `{ toggleTab: vi.fn(() => true) }`.
`experimental_makeActionContext(overrides?)` builds the whole callback context
(`sdk`, `navigate`, `panel`, `composer`, `threadRequests`), so a test keeps
compiling when bb adds a member. Its defaults record calls in `context.calls`
(`sdk` methods reject until you stub them). Spread it and add the callback's own
fields: `run({ ...experimental_makeActionContext({ panel }), threadId: "thr-1", projectId: null })`.

Use the named views: `harness.behavior` drives host inputs,
`harness.inspection` exposes observable state, and `harness.lifecycle` owns
install, atomic reload, and disposal (direct harness members are older
aliases). `lifecycle.reload(factory)` preserves settings/KV/database state; a
throwing replacement leaves the current registrations and API live.
`lifecycle.install()` runs `bb.onInstall` handlers as a fresh install does; a
throwing handler is logged at warn. `emitThreadEvent` accepts the event
names `bb.events.on` does. As on the server, an event for a thread whose
`createdAt` is at or after the start of a pending `threads.spawn` or
`threads.fork` waits until that call returns; emit it from inside the stub,
without awaiting, to test a turn that ends before spawn returns.
`thread.idle`, `thread.failed`, `thread.archived` and `thread.deleted` are
each followed by their `experimental_thread.settled` event, as on the server;
emit the `cancelled` outcome yourself, since the fake has no thread to attach
to a `message.cancelled`.
Thread events are observe-only; there are exactly seven `thread.*` events
(`thread.created`, `thread.active`, `thread.idle`, `thread.failed`,
`thread.archived`, `thread.unarchived`, `thread.deleted`), and handler return
values are ignored.

Inspect: `harness.inspection.sdk.calls` /
`harness.inspection.sdk.callsTo("threads.spawn")` (every
`bb.sdk` call is recorded; unstubbed methods throw naming the path to stub —
`harness.sdk.stub("projects.list", fn)` adds one late), `harness.logEntries`,
`harness.realtimeSignals`, `harness.experimental_hostRpcCalls`,
`harness.needsConfigurationMessages`, and
`harness.registrations` (HTTP and WebSocket routes, rpc methods, services,
schedules, cli, agent tools/configure provider, mention providers). Pass
`agentSkillIds` to `createFakePluginHost` to declare the manifest skill names
available to the configure driver.

`createFakePluginHost` also accepts `appUrl`, `dataDir`, `loopbackBaseUrl`,
saved settings, SDK method overrides, manifest skill ids, shared-tunnel
identities, host-entry presence, declared icon names, and a host-RPC driver. Inspect
provider and AI-service registrations, host RPC calls, signals, and shared-port
declarations through the harness.

`createFakeSdk` is available separately. Pass a nested `overrides` object.
Inspect all calls or calls to one dot-separated method path. Use `stub` to add
or replace a method after creation. An unstubbed call throws and names the
missing path. The fake applies the host's plugin attribution to
`threads.spawn` and `threads.fork`: a `pluginMetadata` seed forces
`origin: "plugin"` and the plugin's id. The fake defaults `pluginId` for
`threads.getPluginMetadata` and `threads.updatePluginMetadata`. Recorded
`threads.spawn` and `threads.fork` calls carry the `origin: "plugin"` and
`originPluginId` defaults, so exact-argument assertions must include those
fields. Invalid
metadata returns a rejected promise and the call is not recorded.
`harness.behavior.resolveAgentConfiguration` passes configure a copy of the
context with a validated, deep-frozen `pluginMetadata` clone and rejects
invalid fixture metadata.

Run `experimental_scanPublicSdkOnly(packageRoot, { allow })` in a package
test. Assert that `violations` and `privateDependencies` are empty. The scanner
checks source and test imports, dynamic import names, relative paths that leave
the package, and private `@bb/*` dependencies. It permits public SDK paths,
Zod, Node modules, package-local files, and declared extra patterns. It skips
`node_modules` and `dist`.

To check that processes exit, observe a handle rather than a PID; a
recycled PID makes `process.kill(pid, 0)` report an unrelated process.
`experimental_trackChildProcesses()` records every `ChildProcess` the test
process spawns, including ones your code spawns internally; assert on
`running()` or await `waitForExit()`, and `dispose()` it in cleanup. For
descendants, call `experimental_createProcessLifeline()` and embed
`lifeline.holdSource("label")` in the descendant's Node script. Then await
`(await lifeline.waitForHolders(1))[0].exited`, clean up with `holder.kill()`,
and `await lifeline.close()` at the end. A shell descendant that must start
instantly, for example one racing a short timeout, can instead redirect into
`experimental_createDescendantPipe()`'s `path` (POSIX only). Await `opened`,
then `closed`.

Host entry written with `@get-bb/plugin/host` — `startHost` from
`@get-bb/plugin/testing/host` gives you typed clients of the services it
provides:

```ts
import { startHost } from "@get-bb/plugin/testing/host";
import { Machine } from "./contract.js";
import entry from "./host.js";

const worker = startHost(entry, { paths: { dataDir, tempDir } });
const result = await worker.service(Machine).setEnabled({ enabled: true });
worker.emitted(Machine, "exited"); // payloads so far
worker.retained; // leases that keep the worker running
await worker.stop();
```

It checks values and limits as described for the harness below.

Host entry (`host.ts`) — `@get-bb/plugin-sdk/testing/host`:

```ts
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import hostEntry from "./host.js";

const harness = experimental_createHostEntryHarness(hostEntry);

const result = await harness.experimental_call("setEnabled", { enabled: true });
await harness.experimental_dispose();
```

This harness applies the real contract schemas, request and lifecycle
cancellation, JSON round-trips, and the 8 MiB result limit. Supply
`experimental_paths` and an `experimental_watch` adapter when the entry needs
them. Inspect validated signals, the retained-worker lease count, and the
lifecycle signal. Disposal aborts calls and watches before it runs the entry
dispose hook. Worker startup, crashes, artifact verification, and reconnect
behavior belong in daemon integration tests, not this in-process harness.

Frontend (`app.tsx`) — `@get-bb/plugin-sdk/testing/app` (vitest + jsdom):

```tsx
// @vitest-environment jsdom
import {
  loadPluginApp,
  mountPluginContentScripts,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";

// loadPluginApp and renderSlot install the test runtime. The SDK looks it up
// when a hook runs, so a static `import app from "./app"` works as well.
const app = await loadPluginApp(() => import("./app"));
// Pass { hasServers: true } to define the app as bb Desktop or the mobile app
// would; experimental_hasServers() is false otherwise, as in a web browser.
const contentScripts = await mountPluginContentScripts(app, {
  pluginId: "my-plugin",
  generation: 1,
});

const slot = renderSlot(
  app.navPanels[0]!,
  { subPath: "" },
  {
    rpc: {
      listNotes: () => ({ root: "/notes", notes: [], error: null }),
    }, // method → handler, calls logged
    settings: { greeting: "hi" }, // useSettings() values
    context: { projectId: "p1", threadId: null }, // useBbContext(); experimental_pluginPanel defaults to null
    realtimeConnectionState: "reconnecting", // useRealtimeConnectionState()
    openUrl: (url) => url.startsWith("https://"),
  },
);
await slot.findByText("…"); // Testing Library queries
await slot.behavior.setRealtimeConnectionState("connected");
await slot.behavior.setComposerScope({
  kind: "queued-message",
  threadId: "t1",
  queuedMessageId: "q1",
  projectId: "p1",
  environmentId: null,
});
await slot.behavior.setComposerText("queued draft");
slot.inspection.rpcCalls;
slot.inspection.navigateCalls;
slot.inspection.composer; // text, visuals, quotes, mentions, and focus activity
slot.lifecycle.unmount();
await contentScripts.lifecycle.dispose();
```

`loadPluginApp` validates registrations with the host's own rules (slot id
patterns, settingsSection optional title, navPanel path,
fileOpener extensions, code-fence renderer languages (exposed as
`app.codeFenceRenderers`), command shortcuts and composer-command scopes
(`app.commands`, `app.composerCommands`; call their `isAvailable` and `run`
with `experimental_makeActionContext()`), and content-script ids/mount
functions) and returns them typed with defaults filled. `mountPluginContentScripts` mirrors ordered
mount, abort-before-cleanup, reverse rollback, exact-once disposal, and
per-window instances. Working examples:
`examples/plugins/slack-bot/server.test.ts` (webhook → kv → recorded spawn →
`thread.idle` reply), `plugins/docs/app.test.tsx` (nav
panel list over rpc + create/open navigation assertions).

Fidelity boundaries: HTTP auth is recorded but not enforced; services and
schedules run only when driven (no restart timers or cron sweep); storage is
process-local and secrets stay in memory; `bb.sdk` is always bound and
unstubbed calls throw; cross-plugin collisions are outside one fake host. The
frontend harness validates SDK registration and synthetic composer behavior.
Its new-thread component does not reproduce host selection reconciliation,
persistence, layout/CSS, routing, crash boundaries, or multi-plugin
arbitration. Use a live loop for those host boundaries.

### Live loop against a running bb

- `bb plugin dev` is the loop: save → rebuild declared `bb.app` and `bb.host`
  artifacts → reload; open app pages pick new UI up live and
  host workers move to the new generation on their next call. Build/reload
  failures print and keep watching (a failed build skips that cycle's
  reload). The directory must already be installed (`bb plugin install .`);
  the watcher ignores `dist/`, `node_modules/`, and `.git/`, batches saves,
  and prints one line per cycle. The dev loop writes readable (unminified)
  `dist/app.js` + `app.css`; `bb plugin build` and installs minify them.
- `bb plugin list` shows status, services, schedules (with last_error),
  handler stats, and the CLI command; `bb plugin logs <id> -f` follows
  `bb.log` output and the plugin's failures, with stacks. Use `--json` only when live help lists that option.
- Exercise wire surfaces directly: `curl -X POST -H "content-type:
  application/json" -d '{}' <server>/api/v1/plugins/<id>/rpc/<method>`,
  `bb <command> …` for the CLI, `bb plugin run <id> …` as the explicit form.
- Keep pure logic in plain functions/modules so it is unit-testable without
  a bb server; the factory file should mostly wire registrations.

BB Official plugins in `plugins/` (a bb checkout):

- `github` — a gh-CLI-backed issue/PR browser in a single navPanel (with
  `headerContent`), subPath-based sub-navigation, shared-ui
  Tabs/Select/DropdownMenu/Badge/Skeleton + sonner toast throughout (in-repo
  plugins import `@bb/shared-ui`; out-of-repo authors vendor the same
  components from the registry), background sync service, rpc + realtime,
  project setting, a `bb github` CLI command, and agent-spawn buttons.
- `docs` (stable plugin id `simple-notes`) — multi-host Docs vaults over
  `bb.sdk.files`, with a Tiptap
  markdown WYSIWYG, nested navigation, images and sandboxed HTML, CLI/HTTP
  operations, autosave with CAS conflicts, native local-vault watching with
  remote polling fallback, a markdown `fileOpener`, message directives, and
  side-panel-only `useComposer()` quote/mention actions.
- `memory` — provider-independent durable agent memory with global/project
  scopes, progressive disclosure, CLI commands, and a Settings editor.

Remaining reference examples in `examples/plugins/`:

- `slack-bot` — headless webhook bot: `auth: "none"` route with signature
  verification, kv thread mapping, `thread.idle` handler, spawn/send,
  needsConfiguration.
- `agent-enrichment` — agent surfaces: CLI command, zod-schema native tool,
  docs mention provider, boolean setting, bundled `skills/` directory.
- `composer-customization` — every composer customization region.

Thread Hover Cards, an out-of-repo example, installs from the BB Community
marketplace (source: https://github.com/brsbl/bb-plugins).
