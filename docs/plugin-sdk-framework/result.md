# Context reduction decision (SDK 0.6.312)

For the current preview, see [Context plugins](authoring.md).
The measurements and source examples below refer to 0.6.312.

Follow-up: the [Cordis-native trial](cordis-trial.md) tests the framework
as the engine rather than adapting the existing entry builder.

Keep the native runtime and adopt the smaller authoring vocabulary.
[Inventory](inventory.md) compares responsibilities; [runtime](runtime.md)
records both working adapters. Cordis supplied dependency lifetimes, not
bb's staging, capability and caller policy, or transport boundary. Replacing
the registry alone would not remove those obligations. This is not a
claim that a full Cordis port is impossible.

Use the [tally example](authoring.md#a-complete-contract-server-and-app)
for a shared declaration. One **command** returns a result. One **state**
read returns an observable in an app and a one-shot result on a server.
An **event** is an occurrence, not a cache or a guarantee of delivery.
No new router, cache, subscription transport or plugin-specific SDK types.

## Migration from 0.6.309

| Prior preview source                           | Current preview source                                                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `stream({ input, output })`                    | `state({ input, output })`                                                                                           |
| `ctx.observe(ctx.remote.x.list, input)`        | `ctx.remote.x.list(input)`                                                                                           |
| `useObserve(api.list, input)`                  | `useObserve(api.list(input))`                                                                                        |
| `ctx.invalidate` after a write                 | Set a cell after commit. For an external writer use the publication's `refresh(member, input?)`.                     |
| `ctx.whileObserved`                            | Supply `{ read, watch }` as the member implementation.                                                               |
| `defineClientService<Model>(key)`              | `defineService<Model>(key)`                                                                                          |
| Per-product change listeners                   | `ctx.on("host.changed", listener, options)` etc., with that product injected                                         |
| Connection token and listener                  | `ctx.on("connection.changed", listener)` for connection lifecycle alone                                              |
| `/next/realtime` channel factory and publisher | Service events, `ctx.emit(service, name, payload)`, app namespace `$on`. Set `channels` only to preserve wire names. |

App models may arrive or disappear after render: `ctx.service(token)`
observes availability and `useService` is its React binding. A server's
`ctx.get` is a point-in-time optional lookup. As of 0.6.321, use the same
service declaration with `ctx.discover` or `ctx.remote.connect` instead of
a separate `defineRemote` descriptor. Lifetimes remain distinct: a worker
does not have an app slot's lifecycle or a server's authority.

The stable entry and default generator are unchanged. Use `--next` only
for deliberate preview trials. Rebuild old preview source only after
migration. Older bundled entries still supply their original adapters;
the host retains the product methods, watch, tags and event bindings
they require. No promise of cross-version preview source compatibility.

## What got smaller

Comparing the parity JSON for `df1a1679a1` to the reduced preview:
759 → 732 preview rows (33 removed, six added), including 57 → 55
exported values. These rows include declarations **and** reachable paths;
they are not 27 distinct concepts. The 391 stable runtime decisions did
not change availability. See [parity](../plugin-sdk-parity.md).

The twelve changed production source files in the [six pilots](pilots.md)
went from 4,986 to 4,993 lines (88 added, 81 deleted, excluding manifests,
tests and the template). Keep Awake lost three; Push Notifications gained
five to preserve both wire aliases and pass explicit delivery callbacks.
The payoff is one fewer registration for each watched source and one
observation convention, not less domain logic. Git and PR Status still
own external reconciliation. The old RPC registration, arbitrary tag
invalidation, dynamic call and discovery surfaces remain partial.

## Verification boundary

The 0.6.309 source was bundled separately and run against the current test
hosts. The old entries could publish and consume a stream, watch and
invalidate it, publish and receive a channel, resolve a late app model and
run a worker call. This tests **old bundles on the new runtime**, not new
source on an old host. A separate Node 22 pack/install exercised the new
starter, twelve negative type cases and the SDK floor diagnostic.

In an isolated production build with one connected app, two alpha views
and a beta view made one initial read and started one producer per input.
Refreshing alpha updated both alpha views, not beta. Removing one twin
stopped neither producer; unmounting both inputs stopped both. An event
sent while unmounted did not replay on remount; the next event arrived.
The generated todo starter also reflected a CLI write in an already
mounted page and an app checkbox edit in the next CLI read. These are
behavior checks, not a network performance or multi-user isolation test.
