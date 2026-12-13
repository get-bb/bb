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
