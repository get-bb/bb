# SDK regression checks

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

- Provider Usage: late inventory, partial implementations, failed refresh,
  interrupted measurement batches, cache reuse, removal and reappearance.
- Provider Retry: two rate-limit failures, an unrelated source, decline,
  retry scheduling and persisted decisions under a fixed clock and jitter.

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

| SDK                     | Contract exercised                                               |
| ----------------------- | ---------------------------------------------------------------- |
| 0.6.304 (published npm) | V1 factory, install, RPC, app action, worker entry and disposal  |
| 0.6.312                 | Separate app and worker builders, old remote namespaces          |
| 0.6.318 and 0.6.320     | Unified builder and old server aliases, connection and discovery |

Preview checks also call an archived server through its app projection,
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
