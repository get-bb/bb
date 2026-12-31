# Plugin regression checks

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

The same scenario drives both versions of bb's own plugins. Each bundle uses the
plugin sources, both plugin packages and the fake hosts of that revision, with
the current checkout's installed dependencies and other workspace packages. The
driver records ordered calls, public results, errors and side effects. The hosts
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
- Drafts: ordinary sends, owned and foreign draft submissions, and grouped
  retries with the draft first or later.
- Push Notifications: compare discovery metadata, the device list, an old
  keyed read and parent-level edit, inherited results and exact refresh tags.
- Thread List: rename the installation, migrate stored preferences, edit
  via the V1 client and CLI, reject a bad update and reset. Compare the
  full snapshots, event origins and exact invalidations. The main list filter
  (`threadLifecycles`) and separate archive view (`showArchived`) have not
  always coexisted. Compare the remaining preferences and check that each
  version hides archived threads by default.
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

## Archived V1 plugin

```sh
pnpm exec turbo run build --filter=@get-bb/plugin-sdk
node packages/plugin-sdk/scripts/regression/archives.mjs
```

This runs `archive/0.6.304.bundle`: a small V1 plugin with the helpers of the
published SDK 0.6.304 built in. CI runs those bytes, **not** the source of the
fixture, and needs no registry or old checkout. The server, app and worker of
the plugin run with the current fake host, registration collector and worker
harness. The script checks install, an RPC call, the app's message action, a
worker call that succeeds and one that is refused, and disposal.

The [installed RPC test](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
also loads the 0.6.304 plugin on a real test server. A V1 caller uses the
same client before and after reloading the archived plugin, Concurrency Limit and
Push Notifications. The check uses the original method names, not aliases
imported from the current plugins. No external notification account is used.

These checks cover old plugins on the current bb, not the other way round. They
do not replace a check in a real browser or with a real daemon.

To build the archive again, use
`node packages/plugin-sdk/scripts/regression/archive/capture.mjs`.
It downloads the pinned npm package, checks its SHA-512 and uses the
workspace esbuild version. It rejects any remaining imports. The result must be
the same byte for byte. Never build the archive with the current SDK to get
around a failure.

## Plugins that start and stop

The server test suite includes these. To run just them:

```sh
pnpm exec turbo run test --filter=@bb/server -- test/services/plugins/plugin-graph.test.ts test/services/plugins/plugin-sdk.test.ts
```

- `plugin-graph.test.ts` adds, changes and removes plugins at random, with six
  fixed seeds. After each step every plugin that should run has exactly one live
  version, and it talks to the active providers. A failure names the seed.
- `plugin-sdk.test.ts` sends bursts of 64 refreshes to eight clients, with one of
  them disconnected each time. Each connected client gets one frame per burst.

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
