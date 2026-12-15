# A plugin system from first principles

**Status:** design sketch with a working kernel. It starts from what a bb
plugin has to do, not from V1, Next or Cordis. Nothing in the product uses it.
[One composable scope](one-scope.md) is the smaller, incremental alternative.

## What a plugin does

1. It adds things to bb: tools, commands, panels, answers to bb's questions.
2. It uses things that can appear, disappear or be replaced at any moment.
3. It runs in up to three places: the server, the app and each machine.
4. All of it has to be undone when the plugin stops.

Most API size comes from giving each _kind of thing_ its own registration,
its own change notification and its own way to cross a wire. None of that is
inherent. Three ideas cover it.

## 1. Need and provide

```ts
export default plugin({ store, threads }, async ({ store, threads }, scope) => {
  scope.provide(command, myCommand);
  scope.provide(tool, myTool);
  scope.provide(gate, (turn) => ({ action: "proceed" }));
});
```

- **`needs`** is a map of imported tokens. The plugin runs only while all of
  them exist. There are no string names, aliases or type augmentation.
- **`provide`** is the only way to add anything. A tool, a command, a panel, a
  decision and a service for other plugins are the same operation. bb's own
  features read and write the same points.
- A `service` has one provider. A `point` collects many.

## 2. Values that change are cells

A cell is a current value plus "it changed". There are three uses:

- **State:** `store.cell(key, schema, initial)` is saved and observable.
- **Derived:** `derive([a, b], (a, b) => ...)`.
- **Contributions:** anything provided to a point may be a cell. bb re-reads it
  on change.

The last one removes a class of API. Settings callbacks, `refresh()`, cache
tags and "please recheck the queue" are all the same event: an input changed.

## 3. Work lives as long as what it is about

```ts
scope.each(probe, async (machine, scope, id) => { ... });
```

`each` runs its body once per provider, on every machine, for as long as that
provider exists. When a machine disconnects, its body ends. When it reconnects,
a new one starts. If the body fails, only that body restarts, with backoff.
`scope.with({ notes }, ...)` does the same for an optional dependency.

That replaces reconnect listeners, wake-ups, retry timers and reconcile loops.

## The whole author API

| You want to                     | You write                             |
| ------------------------------- | ------------------------------------- |
| Depend on something             | `plugin({ threads }, setup)`          |
| Add anything                    | `scope.provide(token, value)`         |
| React to a cell or an event     | `scope.on(source, fn)`                |
| Follow something optional       | `scope.with({ notes }, setup)`        |
| Do work per machine or provider | `scope.each(service, setup)`          |
| Own an outside resource         | `scope.effect(() => cleanup)`         |
| Stop your own async work        | `scope.signal`                        |
| Offer an API to other code      | `service(id, { state, call, event })` |

## Three places, one contract

```ts
// shared.ts
export const limits = service("concurrency-limit:limits", {
  view: state(viewSchema),
  configure: call(configSchema, z.void()),
});

// app.tsx (the React binding is a sketch; the rest is implemented)
export default plugin({ limits }, ({ limits }, scope) => {
  scope.provide(settingsPanel, () => {
    const view = useCell(limits.view);
    return <Limits view={view} onChange={limits.configure} />;
  });
});
```

A connection copies provided services from one place to another. Only services
with a schema cross, and calls are validated on the provider's side. Losing the connection looks like
losing the provider, so there is one failure path. Server, app and machine
code stay in separate files, so server code cannot end up in a browser bundle.

## Permissions

`needs` says what the code uses. It is not a security boundary: plugins run in
bb's process. What the user approves belongs in the manifest, where it can be
read before any code runs. The kernel refuses a `bb:` token that was not
granted, at any depth.

## What it does to real plugins

[zero-plugins.ts](../../tests/cordis-trial/zero-plugins.ts) has the server
logic of two plugins. CLI code is excluded from every number.

| Plugin            | Today | Here |
| ----------------- | ----: | ---: |
| Concurrency Limit |   269 |   59 |
| Keep Awake        |   189 |   12 |

**These are not finished ports.** Left out: input normalization, tailored log
messages, pruning removed machines, Keep Awake's unsupported-platform and
"did not reach the requested state" checks, and existing wire names. Expect
the real numbers to be higher. What disappears for good is the
machinery: the reconcile loops, wake-up flags, backoff timers and change
notices.

All of Concurrency Limit's machine detection becomes:

```ts
scope.each(probe, async (machine, _, id) => {
  const count = await machine.cores();
  await cores.set({ ...cores.get(), [id]: count });
});
```

The [kernel](../../tests/cordis-trial/zero.ts) is 672 lines with no
dependencies, including the wire. [Tests](../../tests/cordis-trial/zero.test.ts)
cover provider loss and return, failed and successful replacement, stale
calls, child restart, permissions, reconnect and both plugins. The network,
the machines and bb's own services are simulated in process.

## What it costs

1. **It is a third system.** V1 bundles must keep working, and Next is mid-migration.
   V1 could be hosted as one plugin that needs everything.
2. **bb's core has to change shape.** `threads.running` and the machine list
   must be cells, and the queue must watch the gate list. This is the real work.
3. **Replacement covers one plugin.** Dependents restart afterwards. Next's
   loader prepares the whole group first and can refuse it; that is better and
   should be carried over.
4. **State is copied eagerly.** A real wire needs to send only what is on
   screen, and to handle large or per-key state such as Git status.
5. **Order between contributors is undefined.** Gates and prompts need a rule.
6. **Machine workers start on demand today.** `each` needs a machine to
   announce its services without keeping a worker running.

## Decisions it would supersede

From the [current list](decisions.md):

- **2, declared grants:** moves from code to the manifest.
- **3, events:** events belong to the service that owns them; decisions become
  points. There is no global event name space.
- **6, compatibility:** the promise stays, but a third entry format has to meet it.
- Decision 1 (services over RPC) and 4 (IDs, not handles) carry over.

## Cheapest way to find out if it is right

Put Keep Awake on it for real, behind the existing loader: one server entry,
one app panel, one machine worker. It touches all three places and none of the
hard questions about ordering or large state.
