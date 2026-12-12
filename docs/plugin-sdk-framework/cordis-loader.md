# Cordis in the server loader

**Result: feasible, not a simplification yet.** Keep this as a review
experiment. No vendor changes were necessary. In this branch Cordis
replaces the registry in the real server, not a test adapter or a runtime
flag. Merging it would change the loader for every server Context entry.
The public entry format, SDK exports, CLI, app and worker protocols are
unchanged. This is not a rollout recommendation.

The [first native trial](cordis-trial.md) demonstrated the same consumer
on either side of RPC. Its single-service handoff switched an experimental
isolation map, then explicitly notified dependents. This experiment uses
unmodified `cordis@4.0.0-rc.15` without either of those operations or
`registry.replace`. The package is still a release candidate, and even
`provide` is marked experimental upstream.

## Who does what

- [ContextServices](../../apps/server/src/services/plugins/context-services.ts)
  registers one Cordis component for each Context entry. Cordis resolves
  required plugin services, admits waiters, orders activation and tears down
  dependents before providers. The previous active/pending registry, manual
  waiter scans and recursive withdrawal are gone. There is no second
  dependency scheduler. bb still indexes fibers by plugin ID, retains
  declarations and service factories, and checks for cycles to explain
  failures that would otherwise look like indefinitely pending fibers.
- [The loader](../../apps/server/src/services/plugins/plugin-runtime.ts)
  owns file and artifact preparation, plugin identity, the entry timeout,
  serialized transitions, per-instance RPC callers, service guards, error
  status, the installed-plugin list and resource disposal. A waiter gets a
  fresh load through the normal lifecycle lock, not a reused aborted handle.
  Services are invoked through the original owner. Stale calls are checked
  both before dispatch and after awaiting the result.
- [Host registrations](../../apps/server/src/services/plugins/plugin-api.ts)
  defer watched RPC subscriptions until activation. Signals and invalidations
  from non-current Context instances are suppressed. Product grants and
  `legacy` are still bound through the SDK; the trusted Cordis root is not
  passed to authors. Optional `ctx.get` reads published plugin services
  without adding a required edge. It cannot request host capability tokens.
  This is not process isolation or a sandbox for arbitrary JS.

## Replacing a provider

1. Initial installs and replacements of entries without published services
   use a single unpublished fiber on the current root. A missing dependency
   leaves the plugin waiting without blocking boot. No candidate services
   are provided to this root until commit.
2. For a provider replacement, register the proposed entry and the installed
   declarations on a private Cordis root. Cordis decides when each can run.
   An unchanged entry with the same injected service identities lends its
   instance to the new root. Otherwise the loader re-applies its installed
   definition with a fresh handle. It does not pick up unrelated file edits.
   Required reads use the staged providers; external callers still see
   the complete previous generation.
3. Reject a cycle, missing required publication, failing factory or failed
   dependent. Dispose the staged fibers, including hooks on failed entries,
   without disposing borrowed instances. Old references remain usable.
4. On success, switch the changed handles and root without an intervening
   await, then let Cordis retire the old generation in dependency order.
   This deliberately changes factory order: new dependents prepare **before**
   old cleanup. Previously the old group stopped before the loader learned
   whether the replacement dependents would start.

The transaction covers **local Context publication and routing**, not
arbitrary side effects. In particular, storage writes, module globals, SDK
calls to other running plugins, post-publication host bookkeeping and
unbounded user disposal hooks are not reversible. Multi-entry changes
involving background services, shared ports, provider or AI registrations
are rejected rather than run two exclusive owners. Standalone exclusive
entries and legacy transitions retain stop-before-start behavior. An
explicit disable or switch back to a legacy factory still suspends required
consumers. Bulk reload is a sequence of per-provider transactions.

## Evidence

[Server loader tests](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
exercise the real plugin service, module loader and database:

- A two-key provider feeds two branches and a single CLI reader. A rejecting
  leaf, a missing key and a cycle each preserve all four identities. While
  the new leaf is deliberately paused the reader returns `one/one`. After
  release it returns `two/two`. An unrelated plugin never restarts.
- Two overlapping provider reloads feeding a shared consumer are serialized.
  The second rejects the new combination and preserves the first commit.
  A subsequent retry succeeds. A retained optional read cannot return a
  result from a generation retired during the call.
- Rejected registrations do not publish notices or start observers. An
  exclusive dependent fails closed. The official Provider Retry plugin
  serves the same stored decision to a new required reader, RPC and CLI
  across reload without restarting an optional reader.

The rejecting-leaf and late-result probes exposed failures against the
pre-change loader: it reported successful replacement before discovering
the broken leaf, and returned the stale result respectively.

**Manual compatibility run:** built a provider bundling the archived SDK
0.6.309 entry implementation from `df1a1679a1`. Installed a current reader
and intermediate plugin first, then the two-service provider in an isolated
production build with a connected daemon. A CLI RPC returned both the
captured and current pair: `one/one:one/one` initially and after a rejected
leaf, then `two/two:two/two` after promotion. Disabling the provider put
both dependents in the waiting graph. Re-enabling it restored the same new
pair. No installed user plugins or running bb instance were changed.

## Cost versus #9644

The three production server source files grew **275 lines net**:
ContextServices +169, plugin runtime +89, API handle +17. These are
line-count deltas, not a claim that moved code is new. The server build
(`dist/start-server.js`, same checkout and toolchain) grew from 9,660,911
to 9,749,736 bytes, or 1,873,205 to 1,894,755 bytes gzipped. The SDK
and browser entries do not import the server runtime.

Node 22.23.2, milliseconds, with the other test suites stopped:

| Synthetic plugins | Baseline install all | Cordis install all | Baseline replace one | Cordis replace one |
| ----------------: | -------------------: | -----------------: | -------------------: | -----------------: |
|                18 |                0.180 |              1.760 |                0.013 |              4.425 |
|                54 |                0.287 |              5.080 |                0.007 |              9.562 |

An earlier version rebuilt a complete root even for initial installs
(about 222 ms at 54 plugins in a development run). Staging new entries on
unpublished fibers removed that cost. Replacing a service provider still
rebuilds the Cordis registrations. The benchmark asserts only one factory
ran per replacement; it is measuring that overhead, not the cost of
restaging dependent plugin code. The previous loader did not offer the
same downstream rollback guarantee.

The full server suite passed (4,958 tests, 3 skipped). The 683 plugin tests
are included in that count. The 18 focused Context cases also passed on
Node 22. The SDK, trial workspace, Provider Retry, Automations and Keep
Awake contributed another 839 passing tests.

### Reproduce

```sh
pnpm exec turbo run test --filter=@bb/server -- test/services/plugins
pnpm exec turbo run typecheck lint:type-aware --filter=@bb/server
pnpm exec turbo run build --filter=@bb/server --filter=@get-bb/plugin-sdk
before=$(mktemp)
git show 4f426f3540:apps/server/src/services/plugins/context-services.ts > "$before"
(cd packages/plugin-sdk && node scripts/compare-context.mjs --before "$before")
rm "$before"
```

The [comparison](../../packages/plugin-sdk/scripts/compare-context.mjs)
also runs two Provider Retry install/withdrawal cycles against the actual
server adapter and direct Cordis. Its optional timing mode uses the same
fake product API, one service per independent plugin, no file I/O or real
disposal work, two warm-ups and the median of nine runs. Reload times are
per operation over eight replacements of one provider. These are registry
measurements, not server startup or end-user latency estimates.

## Recommendation

Do not fork for transactional publication. We can do it upstream, but
re-registering a root costs work proportional to the installed graph even
when almost all plugin instances survive. The extra policy is paying for
stronger rollback than the old loader, not just dependency injection.
Compare a bb-native implementation of these same failure guarantees before
choosing the production engine. Keep the unified authoring vocabulary
regardless of that choice. This experiment does not replace SDK events,
the app/worker runtimes or the network boundary.
