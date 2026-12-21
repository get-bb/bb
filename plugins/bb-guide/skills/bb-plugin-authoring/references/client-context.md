# Client services and live reads

The plugin preview requires SDK 0.6.313; use it only for opt-in entries.
Import from `@get-bb/plugin-sdk/next`.
A state member returns the **latest snapshot** in an app store. On the server
it is a one-shot read. For individual occurrences declare service events.

## Core registrations

SDK 0.6.328+: For a plugin and its own app, defineService(":layout", methods) takes the installed plugin ID. Declare provides: { layout } and ctx.provide("layout", implementation) on the server; inject: [layout] in the app. Use an explicit owner for other consumers. A state member can declare legacyTag to keep one old whole-snapshot refresh name; new members need no tag. SDK 0.6.329+: For V1 readers grouped by a required string ID, declare legacyGroup: { name: "runs", by: "threadId" } on each matching state member. Calling refresh("active", { threadId }) preserves the runs:ID group across those views. Pass the canonical ID. Omit migration aliases for new services.

SDK 0.6.327+: Import targets such as sidebarNavigation, composerRenderer, browserToolbarAction, environmentProviderInputs and messageAction from @get-bb/plugin-sdk/next/app. Inject slots and call ctx.slots.register(target, registration). Keep page.onMessage scoped to its tab and onChange scoped to its form. Message and new-thread actions receive a panel, not the V1 SDK.

Use Original in sidebar navigation, page in the browser toolbar (nullable), scrollElement in the thread list and fullFileContents in a diff renderer. A composerRenderer replaces the composer view; composer is a separate service. Keep useData, item, selectionItem and run on a message action rather than emitting a global event.

## Palette commands and thread actions (SDK 0.6.314)

Import command and threadAction from @get-bb/plugin-sdk/next/app. Inject slots and use ctx.slots.register(command, registration) or ctx.slots.register(threadAction, registration). Use keyScope: "pluginPage" for a page-only shortcut. A thread action reads { threadIds, threads } in useData and returns data for item and bulkItem.

The existing collector owns duplicate IDs, shortcut rules and header placement. Command callbacks receive threadId, projectId and the focused panel. Thread actions receive the panel, data and thread or selection. These are partial mappings: callbacks do not receive the V1 SDK, navigation, composer or thread requests. Audit focused-surface access and retained callbacks before expanding the contract.

## Message renderers (SDK 0.6.315)

Import messageDirective and codeFenceRenderer from @get-bb/plugin-sdk/next/app. Inject slots, then call ctx.slots.register(messageDirective, { id, component }) or ctx.slots.register(codeFenceRenderer, { id, languages, component }). Treat message content as untrusted. Render Original for a fence you cannot display.

The existing host handles directive names, language conflicts, streaming updates and fallback. Check streaming identity and selection when stabilizing these targets.

## Composer customization and commands (SDK 0.6.316)

Import composerCustomization and composerCommand from @get-bb/plugin-sdk/next/app. Inject slots and call ctx.slots.register(composerCustomization, { id, plusMenu, popups }) or ctx.slots.register(composerCommand, { id, title, run }). Both menu and command handlers receive { composer } for the editor handling the action. Use composer.replace(update) or composer.openPopup(id) on that handle.

These partial adapters share command IDs, popup IDs, scopes and validation with V1. The handling composer exposes draft editing, focus and popup controls, not the browser SDK, navigation or submission. Audit additional editor operations before widening it. Use the separately injected composer service for entry-level actions.

## Sidebar footer contributions (SDK 0.6.317)

Import sidebarFooter from @get-bb/plugin-sdk/next/app and inject slots. Register a disclosure with ctx.slots.register(sidebarFooter, { kind: "disclosure", id, label, icon, component }) and keep its open, close and toggle controls. For a button use kind: "action" with onActivate instead of component.

Both V1 footer paths use the same host namespace. These mappings are partial: actions get the focused panel and openPluginDetails, not a browser SDK. Audit the callback scope and controller lifetime before stabilization.

## One reader, two bindings

A shared plugin can consume the same command and event in another server
entry and in the publisher's app. Keep the declaration and reader in a
shared, runtime-independent file. A service in an injection list is
named after the suffix of its key. Use a map to rename it.

```ts
import { definePlugin, defineService, remote } from "@get-bb/plugin-sdk/next";
import * as v from "valibot";

export const jobs = defineService(
  "queue:jobs",
  { read: remote({ input: v.string(), output: v.number() }) },
  { events: { changed: v.string() } },
);

export const reader = definePlugin({
  runtime: "shared",
  inject: [jobs],
  apply(ctx, show: (count: number) => void) {
    ctx.on("jobs/changed", async (id) => {
      const count = await ctx.jobs.read(id, { signal: ctx.signal });
      if (!ctx.signal.aborted) show(count);
    });
  },
});
```

The publisher declares `provides: { jobs }`, installs
`ctx.provide("jobs", { read })` and, after committing a change, awaits
`ctx.emit("jobs/changed", id)`. A required server reader uses
`inject: [jobs]` and `ctx.use(reader, show)`. In the owning app, use
`runtime: "app"`, the same injection, and
`ctx.effect("reader", () => ctx.use(reader, show))`. The disposer aborts
the child's signal, cancels its commands and removes its listeners.
On the server a service event may not shadow a built-in event.
Use a map to rename the service in that case. No server-only methods,
live reads, ambient root or publisher handles are passed to the child.
Keep any data sent over realtime suitable for the existing broadcast.
The app is not a second service publisher.

To type private hooks, augment `Events` in `@get-bb/plugin-sdk/next` with
methods such as `"local/choose"(id: string): string | undefined`.
Use `ctx.on` or `ctx.once` to listen. `await ctx.emit` visits listeners in
order; `ctx.parallel` waits for all and aggregates errors. `ctx.serial`
awaits the first non-nullish answer; `ctx.bail` does so synchronously.
A `waterfall` listener accepts one `next` callback returning the same type
as the listener. Call it at most once. These hooks are private to one
entry generation; none of their control flow crosses a transport.

## hosts (SDK 0.6.324+)

In an app, useObserve(ctx.hosts.observe(id)) reads a host from the live host list. Only ready snapshots have non-null data.

## environments (SDK 0.6.324+)

In an app, useObserve(ctx.environments.observe(id)) reads the existing live detail cache. Ready data is the environment record, not the legacy hook's display labels.

## projects (SDK 0.6.324+)

In an app, useObserve(ctx.projects.observe(id)) reads project data from the project list, including the personal project.

## Observable thread methods (SDK 0.6.324+)

Inject `threads` on the app entry. The read-only app service is not the
server command API. The observe(id) call is synchronous, does not fetch in render,
and returns an observable of the latest sidebar or detail state.

```tsx
import { definePlugin, slots, threads } from "@get-bb/plugin-sdk/next";
import { navigation } from "@get-bb/plugin-sdk/next/app";
import { useObserve, usePluginContext } from "@get-bb/plugin-sdk/next/react";

const app = definePlugin({
  runtime: "app",
  inject: { slots, work: threads },
  apply(ctx) {
    ctx.slots.register(navigation, {
      id: "watch",
      title: "Watch",
      icon: "ListTodo",
      path: "watch",
      component: Watch,
    });
  },
});
export default app;

function Watch({ subPath }: { subPath: string }) {
  const ctx = usePluginContext<typeof app>();
  const state = useObserve(subPath ? ctx.work.observe(subPath) : undefined);
  if (!state) return <span>Select a thread</span>;
  if (state.status !== "ready") return <span>{state.status}</span>;
  return <span>{state.thread.title ?? state.thread.id}</span>;
}
```

Outside React, subscribe to the same store and read `getSnapshot()` after
each notification. The first listener starts observation. The last release
or app unload detaches the watch. Snapshots distinguish `loading`, `ready`,
`notFound` and `error`; only ready has a non-null thread. No event replay.
Tests can provide `loadPluginApp(entry, { threads })` with an `AppThreads`
double, or `renderSlot`'s `appContext` for a standalone component.

## React components and typed slots (SDK 0.6.273+)

Start with a state member, not a model. For example, this page observes a
counter provided by another entry. Keep the service declaration in a shared
contract file.

```tsx
import { definePlugin, defineService, state } from "@get-bb/plugin-sdk/next";
import { navigation } from "@get-bb/plugin-sdk/next/app";
import { createContextHook, useObserve } from "@get-bb/plugin-sdk/next/react";
import * as v from "valibot";

const counter = defineService("counter:values", {
  current: state({ input: v.null(), output: v.number() }),
});

const app = definePlugin({
  runtime: "app",
  inject: ["slots", counter],
  apply(ctx) {
    ctx.slots.register(navigation, {
      id: "counts",
      path: "counts",
      title: "Counts",
      icon: "ListTodo",
      component: Counts,
    });
  },
});
export default app;

const useBB = createContextHook<typeof app>();

function Counts() {
  const { values } = useBB();
  const count = useObserve(values.current());
  if (count.status === "error") return <p>{count.error.message}</p>;
  return <p>{count.status === "ready" ? count.data : "Loading…"}</p>;
}
```

A nested component can call the same hook. For a single use, call
`usePluginContext<typeof app>()` directly. In a separate module use
`import type app from "./app"`; the type selects aliases, not the owner.
The runtime uses the contributing slot's plugin, even inside another plugin's
outlet. Hooks do not grant undeclared capabilities. Register in `apply`,
not during render. See frontend-registration.md for child slots.

Pass the observable returned by the state member to useObserve. Call commands in
event handlers. The host handles subscription, refresh and cancellation.
Use a local model for optimistic edits or other shared state. Only publish
it for service consumers. In React, `const model = useService(token)` follows
activation, replacement and removal. For an observable model, call
`const state = useObserve(model)` before any early returns. Both can be
`undefined` while the provider is absent. See Keep Awake for an example.

## Share a contract and build a client model

This counter example shows both entries together. In a plugin, keep
`counter` and `counterModel` in a shared contract module. Default-export
`server` from the server entry and `app` from the app entry.

```ts
import {
  definePlugin,
  observable,
  defineService,
  remote,
  state,
  type Observable,
  type StreamSnapshot,
} from "@get-bb/plugin-sdk/next";
import * as v from "valibot";

export const counter = defineService("counter:values", {
  current: state({ input: v.null(), output: v.number() }),
  add: remote({ input: v.number(), output: v.number() }),
});

type Model = {
  value: Observable<StreamSnapshot<number>>;
  increment(): Promise<number>;
};
export const counterModel = defineService<Model>("counter:model");

export const server = definePlugin({
  apply(ctx) {
    const current = observable(0);
    ctx.provide(counter, {
      current,
      async add(delta) {
        current.set(current.getSnapshot() + delta);
        return current.getSnapshot();
      },
    });
  },
});

export const app = definePlugin({
  runtime: "app",
  inject: [counter],
  apply(ctx) {
    const api = ctx.values;
    const model = {
      value: api.current(),
      increment: () => api.add(1),
    };
    ctx.provide(counterModel, model);
    ctx.effect("log", () => {
      const log = () => console.log(model.value.getSnapshot());
      const stop = model.value.subscribe(log);
      log();
      return stop;
    });
  },
});
```

Set the cell after committing a change, including writes from the CLI.
For data owned elsewhere use a read source and the publication's refresh
method. For a parameterized read pass the input directly: `api.list({ id })`.
A subscription starts the read, shares the host cache and watches for
invalidation. Subscribe in an effect or view, not during collection.
Unsubscribe when the view closes. The last subscriber releases the watch;
the app generation also stops it on teardown.

`getSnapshot()` returns a stable value between notifications. Narrow on
`status`: `loading`, `ready` with `data`, or `error` with `error`.
Each observer checks the output against its schema, including cached reads.
A subsequent refresh can recover. Keep optimistic state, last confirmed
values and command ordering in the model. See Keep Awake for an example.
React components can use `useSyncExternalStore(value.subscribe, value.getSnapshot)`.
No React dependency is needed for the model.

## Consume an optional app service

Share the typed token in a separate contract file, not the provider's entry.
In another app's apply, create `const service = ctx.service(counterModel)`.
Read and subscribe the same way. Its snapshot is the model or `undefined`
until the provider activates, after withdrawal, or on activation failure.
Switch any nested subscriptions when the model changes. The key, not
JavaScript object identity, binds independently bundled plugins. Match
types across bundles. This does not inject a server service, introduce an
activation dependency, or expose the model over RPC.

To test, use `loadPluginApp(entry, { pluginId, remote })` from
`@get-bb/plugin-sdk/testing/app`. Provide the owning id, a generation
`remote.signal`, a `remote.call` double, and optionally
`remote.onInvalidate(pluginId, listener)` returning an unsubscribe function.
Send the server's tags to that listener, or null for all reads. The test
collector commits after synchronous setup; it does not mount effects.

## Observable app providers (SDK 0.6.324)

Inject providers in an app entry. Read the directory with useObserve(ctx.providers.observe()) or use useObserve(ctx.providers.models(id, route)) and similarly state and usage. Snapshots are read-only; provider mutations and registration are server-only.

Pass `provider.models({environmentId}).observe()` to `useObserve` from `/next/react`. The directory includes disabled providers with known metadata. Use server `providers.list` for routed availability. Health can be `notFound` and usage is a cached read, not a live metering feed.

## App navigation (SDK 0.6.288)

Inject { navigation: navigate } with navigate from /next/app. Use ctx.navigation.toThread(id), toProject, toPluginPanel, toSettings, toPluginManagement, openUrl, threadHref or settingsHref. The navigation token remains the panel registration target.

Call commands from handlers or effects, not during registration. Slot contexts target their own surface; entry commands use the focused surface. Panel options use search, not experimental_search.

## Composer commands (SDK 0.6.289)

Inject composer from /next/app. ctx.composer.open({ initialPrompt, focusPrompt: true }) opens a draft without sending a turn. Use replacePrompt only to intentionally replace an existing draft. insert(parts) and focus() return false when there is no active composer.

## Workspace panes and tabs (SDK 0.6.290)

Inject workspace from /next. On the server, workspace.thread(id) binds open, pane and tabs.get/update. In the app, use workspace.observe() for the split layout, and thread(id).open(), focus() or tabs.observe() for local UI.

An empty pane list means there is no split layout. Focus uses split placement: focus a visible thread or open it if absent. App tab snapshots use the shared thread-detail subscription.

## Sidebar and native folders (SDK 0.6.291)

Use sidebar and dialogs from /next/app in either entry. Server: sidebar.bootstrap(options?), sidebar.page({ cursor }), dialogs.pickFolder({ hostId, clientHostId }). App: useObserve(ctx.sidebar.observe()) for the full navigation snapshot; dialogs.pickFolder({ hostId }) resolves the local client identity and rejects unsupported or remote targets. A null path means dismissal.

## Question renderers and mentions (SDK 0.6.293)

Register the shared contract with ctx.slots.register(question, { component: Card, invalid: Fallback }). InteractionProps<typeof question> exposes validated interaction.payload, submit(value) and cancel(). On the server, inject mentions from /next/app and call mentions.register({ id, label, search, resolve }); use call.signal and return { context, images }.

The fallback can cancel an invalid card. A submission validates against the output schema before forwarding the original JSON. Continue using the same id for existing cards.

## Terminal observation (SDK 0.6.324)

Inject terminals from /next in an app. useObserve(ctx.terminals.observe(id)) reads session metadata, not the PTY stream. Use output(id, { sinceSeq, limitChunks }) explicitly for bounded replay. App entries cannot send input, resize, restart or close a session.

Active observers share core session updates. A foreground metadata refresh every five seconds covers external changes, including sessions without a thread. There is no background output capture. Use useObserve from /next/react for React.

## File openers and terminal navigation (SDK 0.6.298)

Register fileOpener from /next/app with ctx.slots.register(fileOpener, { id, title, extensions, filenames, component }). The component receives path, source with optional hostId, lineRange and Original. Inject navigate to openFilePreview, openFileExternally or openTerminal({ terminalId }) in the owning surface.

Use target.ref on workspace previews for a revision. Render Original to delegate to the built-in viewer. The identity of lineRange changes on repeated navigation. Opening a terminal reveals an existing compatible session; it never creates one. Require SDK 0.6.298 for these navigation methods even when using only the earlier navigate token.

## Observable system configuration (SDK 0.6.300)

Inject system and hosts from /next in an app. useObserve(ctx.system.observe()) reads the current config; useObserve(ctx.hosts.observe()) reads the host directory. Both use the existing app cache and release subscriptions on teardown.

Read primaryHostId explicitly and handle a missing, offline or unknown host before opening a file. Import useObserve from /next/react. Require SDK 0.6.300 for the new hosts.observe method.

## Shared UI preferences (SDK 0.6.301)

Inject preferences from /next. On the server, list() returns saved UI preferences. Use set({ key, value, expectedRevision }) for a guarded write; reset({ key }) resets unconditionally. In an app, useObserve(ctx.preferences.observe()) reads the shared saved snapshot.

These are bb UI preferences, not per-plugin settings. Handle a revision conflict by rereading and reconciling the intended change. The app snapshot does not include uncommitted local edits.
