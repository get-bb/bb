# Cordis as the engine: second trial

**Verdict:** use upstream Cordis for the next integration experiment. Do
not expose a shared root to plugin code or replace the live bb graph yet.
The first [comparison](runtime.md) hosted a bb entry on two registries.
This time the provider and consumer in [retry.ts](../../tests/cordis-trial/retry.ts)
are Cordis components. Neither knows the bb entry ABI. Cordis handles their
dependencies, local events and effects. bb still has to decide what a
plugin is allowed to see and when a new generation becomes visible.

Pinned [cordis@4.0.0-rc.15](https://www.npmjs.com/package/cordis/v/4.0.0-rc.15)
in a private test workspace. No patches, vendored code, production
dependency, public SDK changes or additional network protocol.

## Reproduce

From the repository root after a normal workspace install:

```sh
pnpm exec turbo run test typecheck lint:type-aware --filter=@bb/cordis-trial
pnpm exec turbo run test --filter=@bb/cordis-trial -- bundle.test.ts --silent=false
```

The tests run in process, including jsdom and the SDK's RPC and worker
harnesses. No external provider, real sleep inhibitor or running bb
instance needed. Some tests assert **undesirable** upstream behavior so an
upgrade that changes it forces the decision to be revisited.

## The useful part

The same component subscribes on the server and in the app:

```ts
export const readDecision = defineComponent({
  inject: ["decisions"],
  apply(ctx, report: (value: RetryDiagnostic | null) => void) {
    ctx.on("retry/changed", async (threadId) => {
      report(await ctx.decisions.read({ threadId }));
    });
  },
});
```

On the server the injected object is a local service. In the app it is a
validated RPC proxy supplied by the host. The app sees no KV store or
local-only method. The bridge explicitly forwards one occurrence with a
schema, not all events. There is no remote bail, waterfall or request for
a listener's return value. An emitter does not await remote handling.

- [Kernel](../../tests/cordis-trial/kernel.test.ts): a single registered
  consumer waits, activates, loses the service and reactivates. Listeners,
  once-handlers and effects are released by the owning fiber. Native
  emit, parallel, serial, bail and waterfall work without a bb dispatcher.
- [Gateway](../../tests/cordis-trial/gateway.test.tsx): both readers agree
  on a real Provider Retry diagnostic. The port uses the plugin's KV reader,
  validation and retry policy for the not-routed case. It does **not** port
  CLI, retry scheduling or account-pool discovery. The harness passes the
  captured signal to the app; unknown and invalid signals do not cause RPC.
- [Settings](../../tests/cordis-trial/settings.test.tsx): an unchanged
  Keep Awake server connects a Cordis app and a [Cordis worker](../../tests/cordis-trial/worker.ts).
  The [panel](../../tests/cordis-trial/panel.tsx) uses the real optimistic
  model in a small React slot. CLI changes refresh the mounted view, a click
  updates storage and worker state, withdrawal removes the view, and
  reinstall restores it. The worker uses the real handler with a fake
  process. It separates call cancellation from generation disposal,
  retaining and releasing a single worker lease. The command bridge
  still uses the v1 host ABI.

## Why raw Context is not the public boundary

| Unmodified Cordis test             | Observed result                                                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read an undeclared sibling service | Direct property access throws, but explicit get can resolve it. An isolated child still references the root. Type augmentation is not a per-entry grant. |
| Stage with isolate alone           | Service lookup is isolated, but listeners on the staged fiber receive live events.                                                                       |
| Fail after registry.replace        | The old provider is gone. A previously captured method still runs.                                                                                       |
| Change a service with set          | New lookups see the new object. The consumer does not reactivate; its retained object still points at the old one.                                       |

[Handoff](../../tests/cordis-trial/handoff.ts) demonstrates a different
policy for **one service**. Each candidate gets a private Cordis root and
only the requested KV grant. Only the current generation receives the
bridged event or can forward its notices. A successful provider is published
in a fresh realm of the trusted runtime. Switching the realm and calling
`reflect.notify` lets Cordis rebind dependents. The previous generation is
then retired. A guard checks calls both before and after an await.
[Tests](../../tests/cordis-trial/handoff.test.ts) cover a rejected candidate,
missing dependencies, competing promotions, stale results and withdrawal.

There is no second dependency graph here. There **is** bb-specific
publication policy. The handoff directly updates the `Context.isolate`
symbol map and uses `reflect.notify`; these are experimental surfaces.
It does not prove an atomic multi-service swap, rollback of external writes,
cycle diagnostics, bounded shutdown for stuck activations, cross-plugin
caller attribution or full parity with the production loader. Private
roots are not a sandbox. Host code and test consumers still have trusted
access. Do not hand that authority to arbitrary plugins.

## Cost and live checks

[Browser packing](../../tests/cordis-trial/bundle.test.ts), minified ESM,
React external, Node 22, esbuild 0.28.2:

| Entry                                | Raw bytes | Gzip bytes | Cordis copies |
| ------------------------------------ | --------: | ---------: | ------------: |
| Trial panel including its bb adapter |    14,758 |      5,490 |             0 |
| Shared Cordis root                   |    37,136 |     12,659 |             1 |
| Both in one bundle                   |    52,006 |     17,723 |             1 |

This is not a measurement of the whole bb application. A type-only
Cordis import keeps the panel free of the runtime; actual host sharing
requires supplying that runtime at the integration boundary.

Two additional **manual** checks:

1. Bundled the Keep Awake server with its old SDK from `df1a1679a1`
   (0.6.309) and ran the settings/worker tests with that bundle as the peer.
2. Installed temporary trial entries in an isolated production build using
   ordinary plugin entry points, one server root and one browser root.
   With synthetic failures, the local and remote reader each received
   exactly one decision for each of a normal send, rejected provider
   change and successful promotion. After reloading the outer plugin
   through bb, the open page received one more decision. This exercised
   the real connection, not a production loader migration.

## Follow-up

Two sibling server loaders now exercise the same replacement tests:
[upstream Cordis](https://github.com/get-bb/bb/pull/9655) and
[native transactions with a private authoring trial](native-loader.md).
The latter compares both and supersedes the engine recommendation below.

## Decision gate

Prefer the upstream engine to rebuilding its dispatcher and lifecycle.
Before adoption, test general multi-service replacement with failures and
dependency cycles in the production loader. Seek an upstream-supported
promotion primitive before maintaining a fork. If doing that requires a
parallel graph, keep bb's graph and borrow just the authoring vocabulary:
one injection syntax, ordinary typed event names, owned cleanup and
explicitly forwarded remote events. Do not ship two registries.
