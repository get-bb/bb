# Proposed authoring surface

Design target for the reduction series, not documentation of the 0.6.309
release. [Why change it?](inventory.md) The decision is which concepts
authors see, not which library owns the implementation.

## The three intents

| Intent                    | App code                                     | Semantics                                   |
| ------------------------- | -------------------------------------------- | ------------------------------------------- |
| Do something or read once | `await ctx.remote.tally.add({ amount: 1 })`  | Ordinary call. No automatic retry or cache. |
| See what is true now      | `useObserve(ctx.remote.tally.count())`       | Current snapshot, then updates.             |
| React to an occurrence    | `ctx.remote.tally.$on("milestone", handler)` | Future events only.                         |

An event is not state. A reconnect rereads state; it never replays a toast.
Use cursor-based history if missing an occurrence would be a correctness bug.

## Core

An entry has `inject`, `remotes` and `apply`. Omit what it doesn't need.
The three builders express distinct lifetimes: server activation, synchronous
app registration with mounted effects, and a daemon worker with shorter calls.
Don't unify those by pretending they run on the same machine.

- Local alias: `inject: { threads, log: logger }`. No ambient capabilities.
  Missing required services suspend server activation. Use `ctx.get(token)`
  for optional local plugin services at the point of use.
- Remote alias: `remotes: { tally }`. Never implicitly dispatch remotely if a
  local provider disappears. A server can also discover a provider by a
  declared method, or address a worker explicitly.
- `ctx.provide(token, implementation)` publishes on successful activation.
  Server methods stay guarded and asynchronous across plugin boundaries;
  app-local models can be plain objects.
- `ctx.on(name, listener, options?)` owns a local subscription. Keep existing
  dotted names; don't add a second spelling. Resource events require their
  injected capability and can pass an ID filter and shorter signal.
- `ctx.emit(service, name, payload)` sends an explicitly declared event.
  Only the owner may send. Share the declaration with its own app entry.
  The existing broadcast is not private. Never put secrets in it.
- `ctx.effect(setup)` and `ctx.signal` cover work outside the framework.
  Do not manually wrap a registration already owned by the generation.

```ts
export default definePlugin({
  inject: { threads, log: logger },
  apply(ctx) {
    ctx.on("thread.changed", ({ id }) => {
      if (id) ctx.log.info(id);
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
  apply(ctx) {
    const count = observable(0);
    ctx.provide(tally, {
      count,
      async add({ amount }) {
        const before = count.getSnapshot();
        const next = before + amount;
        count.set(next);
        if (before < 10 && next >= 10) await ctx.emit(tally, "milestone", next);
        return next;
      },
    });
  },
});
```

```tsx
import { useEffect, useState } from "react";
import { defineAppPlugin, slots } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { createContextHook, useObserve } from "@get-bb/plugin-sdk/next/react";
import { tally } from "./contract.js";

const app = defineAppPlugin({
  inject: { slots },
  remotes: { tally },
  apply(ctx) {
    ctx.slots.register(settingsSection, { id: "tally", component: Tally });
  },
});
const useApp = createContextHook<typeof app>();

function Tally() {
  const { tally } = useApp().remote;
  const count = useObserve(tally.count());
  const [notice, setNotice] = useState("");
  useEffect(
    () => tally.$on("milestone", (n) => setNotice("Reached " + n)),
    [tally],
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
    watch: ({ key, signal }) => watchRepository(key, signal),
  },
});
published.refresh("status", { keys: [changedId] });
```

A live app read is a lazy store with `getSnapshot` and `subscribe`.
It must not fetch on render. Equivalent active inputs share work; an
unused render must not leak a permanent registry entry. Keep data and
errors scoped to the owner. Preserve the old wire method and tag aliases
for mixed clients. Only reload intersecting keys. A one-off server call
remains an ordinary call, not an app store.

## Deletion test

There is no need for separate public channel and app-service factories
if the service declaration covers both. Remove general invalidation and
producer registration from Context. Don't replace them with more Context
helpers. Keep a contract adapter for discovery of existing RPC providers
that do not publish a bb service. Preserve existing bundled entries; the
preview can require source migration. Record any divergence from this
design with the actual pilot evidence.
