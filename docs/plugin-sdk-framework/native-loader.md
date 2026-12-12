# Native service transactions versus Cordis

This comparison describes [#9658](https://github.com/get-bb/bb/pull/9658)
(`210e7b821e`). See [Context components](authoring.md) for the public
preview that replaced the private helper.

**Keep bb's registry and borrow the component syntax.** The same reader
works on both sides of the connection. That does not require the same
scheduler on both sides. The native loader passed the same replacement
tests with less code and avoided rebuilding unrelated registrations.
Neither loader is a rollout recommendation.

These are sibling experiments on [#9644](https://github.com/get-bb/bb/pull/9644)
(`4f426f3540`), not two registries behind a flag. The [other loader](https://github.com/get-bb/bb/blob/ea78b50779/docs/plugin-sdk-framework/cordis-loader.md)
([#9655](https://github.com/get-bb/bb/pull/9655)) uses unmodified Cordis
4.0.0-rc.15. The two branches have byte-identical
[host activation](https://github.com/get-bb/bb/blob/210e7b821e/apps/server/src/services/plugins/plugin-runtime.ts),
[registration guards](https://github.com/get-bb/bb/blob/210e7b821e/apps/server/src/services/plugins/plugin-api.ts)
and [loader tests](https://github.com/get-bb/bb/blob/210e7b821e/apps/server/test/services/plugins/plugin-sdk.test.ts).
This branch has no production Cordis dependency. Both change real server
Context loading if merged. Neither changes the public SDK, CLI, app
protocol or host daemon protocol.

## What changes on reload

Previously the loader could report success for a replacement and only
then discover that a dependent could not start. A call started just before
retirement could also return a stale result. Both experiments change
the order: prepare the replacement group before retiring the old group.

[Native ContextServices](https://github.com/get-bb/bb/blob/210e7b821e/apps/server/src/services/plugins/context-services.ts)
keeps installed definitions and indexes their required dependents,
including waiters. For a change to A in A → B,C → D:

1. Walk the reverse edges once, reject cycles and prepare A, both active
   branches and D with fresh handles. Required reads use a draft over the
   live graph. A missing key on the draft A does not fall back to old A.
   Optional lookups do not subscribe to replacement.
2. If D fails, discard D, both branches and A. No live edge or handle has
   moved. Unrelated plugins continue serving. Otherwise commit the new
   edges, instances and service bindings without yielding, publish the
   group, then retire old instances dependent-first. Recheck direct
   waiters through the normal loading path.
3. Serialize graph changes. Check callers and service generations before
   dispatch and after awaiting the result. Hold RPC watches until
   activation and suppress staged signals and invalidations.

Cordis instead prepares a private root for a published provider swap,
reusing instances with unchanged injections. This lets Cordis own
activation and teardown order, but it must register the installed graph
again. Native owns that ordering and its reverse index. It stages
independent branches serially; Cordis can overlap them. A workload
dominated by long, independent plugin factories could favor concurrency.

**Scope:** this is atomic publication and routing of required local
services, not a transaction over arbitrary plugin work. It cannot undo KV
writes, module globals, calls to other plugins or post-publication
bookkeeping, or bound a stuck disposal hook. Multi-entry changes with
background services, shared ports, provider or AI registrations reject
rather than run conflicting owners. Standalone exclusive and legacy
changes keep stop-before-start behavior. Bulk reload is not one transaction.

## Size and work

| Server build           | Registry lines | Net lines across three production files vs #9644 | start-server.js bytes | Gzip bytes |
| ---------------------- | -------------: | -----------------------------------------------: | --------------------: | ---------: |
| #9644, weaker rollback |            233 |                                                0 |             9,660,911 |  1,873,205 |
| #9655, Cordis          |            402 |                                             +275 |             9,749,736 |  1,894,755 |
| Native transactions    |            342 |                                             +215 |             9,665,798 |  1,874,399 |

This is **60 fewer lines and 20,356 fewer gzip bytes** than the Cordis
loader, not a deletion against the original loader. Both pay for the
same additional host policy (+89 runtime, +17 API handle). Line counts
include moves and formatting. Build sizes use the same checkout and
toolchain. The authoring experiment below is not in those builds.

Node 22.23.2, median milliseconds:

| Entries | Registry | Install all | Replace one | Replace diamond | Reject diamond |
| ------: | -------- | ----------: | ----------: | --------------: | -------------: |
|      18 | Cordis   |       1.740 |       2.661 |           2.730 |          2.683 |
|      18 | Native   |       0.139 |       0.008 |           0.033 |          0.043 |
|      54 | Cordis   |       4.509 |       7.292 |           7.365 |          7.165 |
|      54 | Native   |       0.340 |       0.006 |           0.029 |          0.037 |

The [paired probe](https://github.com/get-bb/bb/blob/210e7b821e/packages/plugin-sdk/scripts/compare-context.mjs)
loads each actual registry against identical fake host bindings, with one
four-entry diamond among otherwise independent providers. Two warm-ups,
then nine runs. Installation is a total; replacement and rejection are
per operation over eight attempts. It checks the number of factory starts
(N, 8, 32 and 32), the last accepted pair after eight rejected leaves,
and, outside timing, failed and successful changes of required edge,
withdrawal and suspension. No real file, database or disposal work is
timed. Reversing execution order gave 0.029 ms native and 7.417 ms Cordis
for the 54-entry diamond replacement. This measures scheduling, **not** end-to-end
reload latency or a general performance claim about Cordis.

## Can we keep the author experience?

Yes for the reader. This [private component](https://github.com/get-bb/bb/blob/210e7b821e/tests/cordis-trial/native-retry.ts)
uses the same body as the [Cordis reader](https://github.com/get-bb/bb/blob/210e7b821e/tests/cordis-trial/retry.ts):

```ts
const readDecision = defineComponent({
  inject: ["decisions"],
  apply(ctx, report: Report) {
    ctx.on("retry/changed", async (threadId) => {
      report(await ctx.decisions.read({ threadId }));
    });
  },
});
```

The difference is in the binding, not the read:

- A trial provider uses Provider Retry's decision logic, storage reader
  and RPC schemas. Another server entry receives the required service.
  An explicitly local `listen` method subscribes through the publisher;
  it is not a global cross-plugin bus and is never exported over RPC.
- An app effect instead gets the projected read method and subscribes via
  `$on` to a validated `decision.changed` notice. Both bindings pass the
  same narrow read capability to the component. An unknown channel or
  invalid payload cannot trigger an app read. Disposing the reader stops
  delivery. No new transport or plugin-specific SDK types.
- The [private helper](https://github.com/get-bb/bb/blob/210e7b821e/tests/cordis-trial/native-scope.ts) selects
  injected properties at runtime as well as in TypeScript. Listeners
  receive `on` and `once`, not a root, ambient host or dispatch authority.
  The scope owner can use ordered, awaitable `emit` (bb semantics, not
  Cordis fire-and-forget), all-settled `parallel`, first non-nullish
  `serial` and synchronous `bail`, or a next-once `waterfall`. Return values
  and control flow stay local. This is a vocabulary trial, not a full
  Cordis implementation or a JavaScript sandbox.

The helper alone is 118 lines, 1,358 bytes minified or **678 bytes gzip**
as a standalone browser export, with zero Cordis copies. The 120-line
fixture includes the contract, provider and both bindings. None is part
of the public SDK. These numbers are not an incremental app cost or a
comparison against all of Cordis. If shipped, the helper would be code
we maintain; it would more than consume the 60-line registry difference.

**Next decision:** keep explicit service contracts and event projection.
If this syntax is worth adopting, make the local and app subscription
bindings derive from one declared event rather than asking authors to
write both bridges. Start with the common listener surface; do not make
every dispatch mode public just because the experiment supports it.

## Verification

All 18 focused server cases passed on Node 22 and 24. They include a
paused and a failing leaf, missing
publication, cycle, overlapping changes, old calls, staged observers,
exclusive resources and the official Provider Retry reader. The original
loader failed the late-result and rejected-leaf probes. The two new
loaders pass the same assertions.

In a disposable production build with a connected worker, we installed a
current CLI reader and bridge before the provider bundled with SDK
0.6.309 (`df1a1679a1`). The CLI read of captured and current services
returned `one/one:one/one` before and after a failed replacement,
`two/two:two/two` after promotion. Disabling the provider suspended both
consumers; re-enabling restored the new pair. This smoke checks the real
loader. The private component separately uses the real registry with fake
host bindings for the local path, and the SDK app harness for realtime
and RPC.

The full server suite passed 4,958 tests (3 skipped). The SDK, Provider
Retry, Automations, Keep Awake and private trial passed another 845,
including [dispatch, capability and app tests](https://github.com/get-bb/bb/blob/210e7b821e/tests/cordis-trial/native.test.tsx).
The private [bundle test](https://github.com/get-bb/bb/blob/210e7b821e/tests/cordis-trial/bundle.test.ts) measures
the helpers separately from the upstream browser host.

From a checkout of `210e7b821e` with dependencies installed and the sibling commit fetched:

```sh
pnpm exec turbo run build --filter=@bb/server --filter=@get-bb/plugin-sdk
pnpm exec turbo run test typecheck lint:type-aware --filter=@bb/server --filter=@bb/cordis-trial --filter=@get-bb/plugin-sdk --filter=bb-plugin-provider-retry --filter=bb-plugin-keep-awake --filter=bb-plugin-automations
pnpm exec turbo run test --filter=@bb/cordis-trial -- bundle.test.ts --silent=false
file=$(mktemp)
git show ea78b50779:apps/server/src/services/plugins/context-services.ts > "$file"
(cd packages/plugin-sdk && node scripts/compare-context.mjs --cordis "$file")
rm "$file"
```
