# Proposal: one composable scope

**Status:** proposal with a private prototype. No SDK, loader or plugin changed.
Needs agreement on [the reversal below](#what-this-would-change-in-our-decisions).

Next already took Cordis' vocabulary: `inject`, `provide`, `on`, `effect`.
It did not take the idea that makes Cordis small: **a plugin is a component,
and a component can use other components.** Next has a separate construct for
each kind of child instead. This proposal adds the missing idea and removes
those constructs. It keeps bb's registry; the
[loader comparison](native-loader.md) still stands.

## One child, not four

| Today                                                         | Proposed                                           |
| ------------------------------------------------------------- | -------------------------------------------------- |
| `definePlugin({ runtime: "shared" })` + `ctx.use(reader, fn)` | `ctx.use(child, config)`                           |
| `ctx.inject([notes], child => ...)`, a reduced context        | `ctx.use(child)` where the child injects `notes`   |
| `background.service(name, run => ...)` with `run.effect`      | `ctx.loop(name, ctx => pass)`, an ordinary Context |
| `ctx.on(name, fn, { signal })` to shorten a listener          | Call `ctx.on` on the child                         |
| `ctx.effect(setup)`, returns nothing                          | Returns an undo; accepts a generator               |

```ts
const gate = component({
  inject: ["threads", "message/beforeDispatch"],
  apply(ctx, limits: Stored<Limits>) {
    ctx.on("thread/idle", () => ctx.threads.queue.recheck());
    ctx.on("message/beforeDispatch", async () => {
      const running = await ctx.threads.listRunning();
      return running.length < limits.getSnapshot().max
        ? { action: "proceed" }
        : { action: "wait", reason: "Limit reached" };
    });
  },
});

export default plugin({
  inject: ["storage", "threads", "message/beforeDispatch"],
  async apply(ctx) {
    const limits = await ctx.stored("limits", limitsSchema, { max: 4 });
    ctx.use(gate, limits); // returns an undo
  },
});
```

Rules:

- **The entry's `inject` is the whole grant.** A child names a subset. Asking
  for a core capability that the entry lacks is a type error and a runtime
  error, never a wait. Cordis has no equivalent.
- **A child may inject another plugin's service that the entry does not.**
  It stays pending until the provider is live, stops when it is withdrawn and
  starts again on replacement. The entry is unaffected.
- **Activation waits for async children.** One failing child fails the
  candidate, so the previous version keeps serving.
- Cleanup runs newest first, and children go before their parent.

## One member map per service

`defineService` splits members, events and wire names over three objects.

```ts
export const limits = service("concurrency-limit:limits", {
  configuration: cell(view, { wire: "getConfiguration" }), // true now
  update: call(input, view, { wire: "setConfiguration" }), // do once
  changed: event(z.object({}), { wire: "configuration-changed" }), // happened
});
```

It returns the same declaration, so existing apps and the RPC projection do not
change. `inject` and `provides` are both lists; the alias comes from the key.

## Two helpers for code plugins keep rewriting

These are not from Cordis. Concurrency Limit and Keep Awake each contain both
patterns by hand.

- `ctx.stored(key, schema, initial)`: a validated value that survives restart.
- `ctx.loop(name, setup)`: a supervised pass with `wake(key?)`, coalescing and
  backoff. A failure is owed a full pass.

## Evidence

[scope.ts](../../tests/cordis-trial/scope.ts) runs on the published Next API.
[limits.ts](../../tests/cordis-trial/limits.ts) ports Concurrency Limit's
server. [limits.test.ts](../../tests/cordis-trial/limits.test.ts) runs that
plugin's own suite, unmodified, against the port.

- 513 lines became 456, including the port's own service declaration. The capacity detector went
  from 151 to 76. The rest is mostly CLI and policy, which this cannot shrink.
- The layer is 462 lines. Some of that would replace SDK code; how much is
  not measured.
- The hand-written loop has a bug that `loop` does not: if one machine's
  capacity check fails and another connects before the retry, the first is
  never retried. [scope.test.ts](../../tests/cordis-trial/scope.test.ts)
  shows both.
- One-off, not committed: the server's optional-service lifecycle test passed
  through the production loader with its observer rewritten as a component.
  Same trace across install, failed reload, replacement and withdrawal.

```sh
pnpm exec turbo run test typecheck --filter=@bb/cordis-trial
```

## What this would change in our decisions

- **Reverses:** [authoring](authoring.md#core) gives an optional child
  "declared methods, service events and a signal, not the parent Context", and
  shared children no state. Here a child gets a full Context, limited to what it
  names. The grant boundary stays at the entry.
- **Respells, does not change:** [decision 1](decisions.md#1-provide-services-not-an-rpc-api).
  One contract, RPC still only a transport.
- **Extends:** [decision 2](decisions.md#2-grant-only-what-the-entry-declares) to children.

## Not solved

1. **CLI commands, background work and app slots cannot be undone.** Their
   registrars close after `apply` and return no disposer. Ending a child early
   leaves them until the entry reloads. This is the main core change needed.
2. A child's core services are revoked with the entry, not with the child.
3. Server only. App and host entries, and components shared between them, are
   not prototyped. State reads differ between the two, so sharing needs a rule.
4. `cell` supplies its own empty input schema. Its published description for
   discoverable services is not checked.

## If we go ahead

1. Return disposers from the CLI, background and slot registrars.
2. Generalize `ctx.use` in Next; keep `ctx.inject` and `shared` as adapters for
   compiled bundles.
3. Add the member map as an overload of `defineService`.
4. Move Keep Awake, then decide whether `stored` and `loop` earn a public name.
