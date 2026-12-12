# Client services and live reads

Use SDK 0.6.271 or newer and import from `@get-bb/plugin-sdk/next`.
A stream is a remote method that returns the **latest snapshot**. You can
call it once or observe changes. It is not an event log or a sequence of
chunks. Use the existing realtime API for individual events. For keyed
batch reads keep the keyed RPC hooks.

## Share a contract and build a client model

This counter example shows both entries together. In a plugin, keep
`counter` and `counterModel` in a shared contract module. Default-export
`server` from the server entry and `app` from the app entry.

```ts
import {
  defineAppPlugin,
  defineClientService,
  definePlugin,
  defineService,
  remote,
  stream,
  type Observable,
  type StreamSnapshot,
} from "@get-bb/plugin-sdk/next";
import * as v from "valibot";

export const counter = defineService("counter:values", {
  current: stream({ input: v.null(), output: v.number() }),
  add: remote({ input: v.number(), output: v.number() }),
});

type Model = {
  value: Observable<StreamSnapshot<number>>;
  increment(): Promise<number>;
};
export const counterModel = defineClientService<Model>("counter:model");

export const server = definePlugin({
  apply(ctx) {
    let value = 0;
    ctx.provide(counter, {
      async current() {
        return value;
      },
      async add(delta) {
        value += delta;
        ctx.invalidate(counter, "current");
        return value;
      },
    });
  },
});

export const app = defineAppPlugin({
  remotes: { counter },
  apply(ctx) {
    const api = ctx.remote.counter;
    const model = {
      value: ctx.observe(api.current),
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

Invalidate after committing a change, including writes outside RPC such as
CLI commands, background work and host events. A refresh covers all inputs
of that member in your plugin. Use the same method name on the wire when
migrating an existing read. Don't invalidate on a read or a failed write.

Create the observable once. Pass the original remote method, not a wrapper.
For a parameterized read pass its input second: `ctx.observe(api.list, { id })`.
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
