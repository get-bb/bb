# SDK regression checks

A migration is complete when we can demonstrate preservation of existing
user-facing behavior, except for explicitly approved changes. Include the
before/after evidence and any remaining test gaps in the review.

See the [compatibility matrix](compatibility.md) for entry, SDK and artifact
version boundaries and the proposed release gate.

## Comparing behavior

From the repo root after installing dependencies, run:

```sh
node packages/plugin-sdk/scripts/regression/compare.mjs --base origin/main
```

The candidate is the **committed** HEAD. Pass `--head <revision>` to
replay a historical change. Both revisions must be available locally.
CI uses the comparison SHA from the plan job and the checked-out merge
commit for PRs. A manual dispatch without a base cannot run this comparison.

The same scenario drives both versions. Each bundle uses that revision's
plugin sources **and** SDK Next and fake host sources, with the current
checkout's installed dependencies and other workspace packages. The driver
records ordered calls, public results, errors and side effects. The hosts
use synthetic data; no live provider, user database or account is involved.
This tests a migration, not dependency changes or a deployment.
A plugin written with `@get-bb/plugin` runs through that package's own
`startPlugin`. The replay ignores the names that only the new API uses
(`svc.*`) and still requires every V1 name.

- Provider Usage: late inventory, partial implementations, failed refresh,
  interrupted measurement batches, cache reuse, removal and reappearance.
- Provider Retry: two rate-limit failures, an unrelated source, decline,
  retry scheduling and persisted decisions under a fixed clock and jitter.
- BB Guide: compare the introduction and selected skills across four settings combinations.
- Resource methods: compare six server services across the old handles and
  ID-first calls, including queued messages vs. workspace queries, nested
  job IDs, terminal cursors, model routing and rejected cancelled reads.
- Drafts: ordinary sends, owned and foreign draft submissions, and grouped
  retries with the draft first or later. The V1 server is run as a factory.
- Push Notifications: compare discovery metadata, the device list, an old
  keyed read and parent-level edit, inherited results and exact refresh tags.
- Thread List: rename the installation, migrate stored preferences, edit
  via the V1 client and CLI, reject a bad update and reset. Compare the
  full snapshots, event origins and exact invalidations.
- Project checkout: refuse a busy branch switch, attach a shared checkout,
  deliver matching worker progress and ignore unrelated and late events.
- Personal folder: create, refuse removal without a machine, then clean up.
  Check the host, operation names, path key and owned directory.
- Docs: verify the exact method, path and token policy of all eight routes,
  then compare malformed JSON and invalid input responses.
- Concurrency Limit: join-turn bypass, persisted limits, wait decisions,
  configuration readback and legacy notifications, idle-event rechecks, then
  release after capacity frees.
- Automations: reject malformed definitions, apply defaults, resolve a
  target thread, check project isolation, pause and resume a recurring
  schedule, dispatch once for a repeated idempotency key, settle the
  fake thread, compare change signals and reload before deleting.
- Git working tree: compare the 15 published methods, cached and explicit
  status, branches, patches, merge-base writes and Viewed marks across
  reload and CLI reads. Watches on patches, branches and Viewed start
  silently. Assert no frame on acquisition and one combined frame on
  explicit refresh.
- GitHub PR Status: compare discovery schemas, batched rows, a saved
  draft across reload, CLI ready, merge method and refusal handling. Check
  each action reaches the fake machine once, and none when disconnected.
- Repository workers: use a disposable Git checkout for clean and edited
  status, patch contents, conditional snapshots, cancellation and teardown.
  Compare upstream refs and a batched detached-HEAD/missing-folder lookup
  without invoking a live GitHub action.
- Workflows: compare latest and selected runs, trimmed inputs, lists and
  cross-thread denials. Cancel a queued fixture once, check the exact
  origin-thread invalidation, repeat the stop, then reload. No worker
  or child thread starts in this replay.
- Storage Retention: rename the installation, reject an offline scan,
  save policy via CLI and a V1 client during a blocked machine read, then
  compare partial results, machine scope and both change channels.
  Delete an archived fixture, defer finalization while
  writing one cold copy, roll back a failed activation, then reload and
  restore the exact bytes. The fake host owns a temporary SQLite database
  and directory. Replay the worker against an isolated trash fixture:
  reject invalid and cancelled requests, verify successful cleanup, drained
  leases and unchanged neighboring bytes, then dispose. No real threads
  are touched.

Add a scenario when migrating a new behavior. Assert the expected outcome
as well as comparing traces, so two broken implementations cannot silently
agree. Keep clocks, network and external state controlled. If CI reports a
difference, reproduce it on the same SHAs. Preserve the old behavior or
document the intentional change and narrow the relevant assertion in review.
Do not regenerate a candidate transcript as the reference.

## Archived consumers

```sh
pnpm exec turbo run build --filter=@get-bb/plugin-sdk
node packages/plugin-sdk/scripts/regression/archives.mjs
```

Affected CI runs the checked-in ESM bytes, **not** the fixture source. No
registry or historical checkout is required. Each fixture is a small
consumer with its original helpers bundled. Its server, app and worker
run with the current fake host, registration collector and worker harness.

| SDK                     | Contract exercised                                                       |
| ----------------------- | ------------------------------------------------------------------------ |
| 0.6.304 (published npm) | V1 factory, install, RPC, app action, worker entry and disposal          |
| 0.6.312                 | Separate app and worker builders, old remote namespaces                  |
| 0.6.318 and 0.6.320     | Unified builder and old server aliases, connection and discovery         |
| 0.6.321                 | Pre-event server contributions and all six server resource handles       |
| 0.6.324                 | Direct host ID, instruction listener, service wire alias, app and worker |

The [installed RPC test](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
also loads the .304 registrar on a real test server. A V1 caller uses the
same client before and after reloading the registrar, Concurrency Limit and
Push Notifications. The check uses the original method names, not aliases
imported from the current plugins. No external notification account is used.

Multi-runtime preview checks call an archived server through its app projection,
reject invalid input, retire the reader and dispose both server and worker.
These are adapter checks, not browser rendering or production daemon tests.
They cover old consumers on the current runtime, not the opposite direction.

For a deliberate fixture addition only, use
`node packages/plugin-sdk/scripts/regression/archive/capture.mjs`.
It needs the Git revisions in the script, the pinned npm tarball (SHA-512
checked before extraction) and the workspace esbuild version. It rejects
any remaining imports. Review the entry source and check that unchanged
bundles reproduce byte for byte. Never regenerate them with the current
SDK to get around a failure.

## Repeated lifetimes

The regular server and SDK test suites include these fixtures. To run
just the relevant files:

```sh
pnpm exec turbo run test --filter=@bb/server -- test/services/plugins/plugin-sdk.test.ts
pnpm exec turbo run test --filter=@get-bb/plugin-sdk -- src/testing/__tests__/next-producers.test.ts
```

The installed-server fixture shuffles replacement, failed activation,
withdrawal and consumer restart with a fixed seed (0x821), six rounds
of four operations. A read spans each transition. Each commit must have
one live optional reader, one event delivery and no usable old handle;
rollback must preserve the same reader. Check the round and action on
failure. All lifetimes must close exactly once with their signals aborted.

The SDK fixture drives 64 overlapping waves of eight observers through the
fake host. It also cancels setup, repeats releases, replays old refreshes
and disposes the owner while refresh is queued. It checks exact active
resources and invalidation tags, not garbage collection or heap size.

## Migration and performance budgets

```sh
pnpm exec turbo run build build:types --filter=@get-bb/plugin-sdk
node packages/plugin-sdk/scripts/regression/budgets.mjs --base origin/main
```

Unlike behavioral replay, this checks the **working tree** and its current
built artifacts. Rebuild after editing. Affected CI uses the same comparison
SHA for both checks. Without a base, only the declaration inventory, entry
sizes and export checks run. No report is generated into a shipping package.

- Compare base parity decisions to the current validated declarations by
  stable key. No disappearing declarations, available → partial or worse,
  partial → unavailable, shared → adapter, or dropped test-file links.
  Renaming a Next target is allowed if the mapping remains valid.
- Compare the two migration reports by package and runtime. A file move
  isn't a regression. Neither is moving an entry to `@get-bb/plugin`, but
  moving it back is. Removing a Next entry, returning it to V1, adding a
  legacy grant to a Next entry or leaving an ambiguous report is. This is
  a syntax check, not a proof of what a plugin does with its grants. V1 is
  still supported. A linked file does not prove the behavior is covered.
- Check **both** the public Next value declarations and built JS exports
  by name. `scripts/regression/budgets.json` in the SDK package lists the
  reviewed names and raw output byte ceilings. Gzip sizes are informational.
  Inspect the generated JS before accepting any growth. A new surface or
  budget requires an explicit diff and rationale; never refresh from HEAD
  automatically. If a legitimate reorganization changes the identity of a
  protected entry or evidence file, review the specific move and account for
  it in the comparison with a focused test. Do not disable a whole check.

| SDK .329 entry | Raw bytes | Ceiling | Values |
| -------------- | --------: | ------: | -----: |
| `/next`        |    27,564 |  29,000 |     26 |
| `/next/app`    |     3,387 |   3,400 |     46 |
| `/next/react`  |       974 |   1,050 |      4 |
| `/next/system` |       259 |     280 |      4 |

The .327 app budget adds 21 named slot targets to the same import path.
The 1,425 new bytes are string constants and their exports. The collector,
React wrappers and action projections stay in the host, not in plugin bundles.
No other entry budget changes.

The .328 source bundle test also measures the full minified browser entry.
Owner checks for forkable contracts take it from 5,114 to 5,152 gzip bytes
with the pinned bundler. The test allows 64 more bytes (5,184 total).
Owner resolution and snapshot tag validation run in the host. No exports,
React or validator dependencies were added; the raw budgets are unchanged.

The .329 group metadata is resolved in the host. The browser entry remains
5,152 gzip bytes. Mixed-reader tests check one delivery per matching view
and no delivery to a loaded sibling group. The fake host records tags
before notifying listeners; nested composer slots use their parent Context.

The SDK and server suites gate **work**, not wall time:

- `next-stream.test.ts`: 512 subscribers (8 inputs × 16 reader generations
  × 4 subscribers), 8 initial RPCs, 128 watch and topic leases each. A
  refresh and 64 more invalidations during that read must produce just
  two more RPCs, only for the selected input. No superseded data, duplicate
  deliveries, unmatched releases or further reads after disposal.
- `next-react.test.tsx`: one loading and one ready render for each of the
  initial, changed and remounted inputs. This measures the mounted React
  slot in jsdom, not browser frame timings.
- Server `plugin-sdk.test.ts`: each of eight bursts of 64 refreshes sends
  one frame to each of seven connected subscribers, none to the currently
  disconnected client. Uses the real hub with in-memory sockets.

### Installed pilot profile

```sh
pnpm exec turbo run test --filter=@bb/server --force -- test/services/plugins/plugin-sdk.test.ts -t 'profiles installed Provider Retry' --silent=false --maxWorkers=1
```

The isolated server installs the bundled Provider Retry plugin, reloads it
once, then measures 12 warm reloads. Each must change the active API and
leave exactly one decision endpoint. The profile also reports elapsed time,
process heap before and after warm reloads and process CPU time over a
200 ms idle interval. Compare several fresh workers on the same machine
and Node version. These numbers include loader and test-process overhead.
They are diagnostics, not reliable CI limits or a retained-memory test.

Initial SDK .321 sample on Linux x64, Node 22.23.2, three fresh workers:
28–33 ms install, 200–204 ms first reload, 7.8–8.0 ms median warm reload,
3.0–3.8 ms process CPU over the idle interval. Without forced GC the heap
delta ranged from −14.7 MB to +12.3 MB. Keep the first reload separate;
averaging it into subsequent reloads masks the steady-state cost.

For context the same test copied into an isolated checkout of main
(`d99673a206`, SDK .318) gave 29–39 ms install, 300–325 ms first reload,
7.4–7.9 ms median warm reload and 2.9–3.1 ms idle CPU across three fresh
workers. Different checkout and build caches can affect cold loads; this
does not establish a speedup.

## Speed when an area moves

Check two things before and after an area of the app moves into a plugin.

- **Redraws.** `tests/render-invariants` runs in CI. It fails when a streaming
  answer draws a finished timeline row again, or when a change in one thread
  draws another thread's sidebar row.
- **Open time.** Run this on both commits, on the same machine:

  ```sh
  pnpm exec turbo run measure:open --filter=@bb/render-invariants
  ```

  It opens the home screen and a long thread nine times with a slowed CPU. It
  prints the median time and the range until each part shows, and how much
  script the page loaded. CI doesn't run it, because times on shared machines
  vary too much to fail a build on.
