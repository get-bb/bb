# R12 · Separate adoption from extraction

BB-215 tracks two independent questions: **which installed entry changed**
and **which implementation actually ran**. These are review assignments,
not completed migrations. The [R11 hold](release-review.md) still applies.
Use BB Tasks with `sdk-redesign` plus `track-a` or `track-b`. Keep an
entry open until its merged evidence or reviewed exception is recorded.
Do not mark a domain routed because a plugin can call a wrapper.

## A · First-party adoption (BB-104)

The [assignment file](../../packages/plugin-sdk/scripts/regression/adoption.json)
keys each of the 118 bundled entries by package and runtime. Each task has
the corresponding entry paths and its own comparison scenarios. Row counts
below are the R10 checkpoint, **not** adoption targets or pass counts.

| BB task | Shared dependencies                 | Server | App | Host |
| ------- | ----------------------------------- | -----: | --: | ---: |
| BB-216  | Author tools and documentation      |      3 |   3 |    0 |
| BB-217  | Tasks, notes and memory             |      3 |   3 |    0 |
| BB-218  | Source control                      |      4 |   4 |    2 |
| BB-219  | Scheduling and retry                |      6 |   5 |    1 |
| BB-220  | Maintenance and background services |      3 |   3 |    2 |
| BB-221  | Composer and thread interactions    |      6 |   6 |    0 |
| BB-222  | Navigation, rendering and panels    |      8 |   8 |    0 |
| BB-223  | Tools and agent configuration       |      5 |   3 |    2 |
| BB-224  | Accounts and remote controls        |      5 |   5 |    0 |
| BB-225  | Environment adapters                |      4 |   3 |    3 |
| BB-226  | Models and agent providers          |      7 |   6 |    5 |
| Total   | 54 packages                         |     54 |  49 |   15 |

Run the [migration report](roadmap.md#starting-point) and
[budget check](regression.md#migration-and-performance-budgets). The
[assignment check](../../packages/plugin-sdk/scripts/regression/limits.mjs)
detects new, lost and duplicate runtime assignments. A file move does
not change the key. For a new bundled runtime, assign it to an adoption
task. For a removal, record the disposition before updating this list.
A task ID is not proof of a replay or an approved exception.

- Keep V1 and compiled preview controls. An entry without a legacy
  import can still use an old hook or depend on another entry's behavior.
  The [five mixed servers](service-coverage.md#five-mixed-servers-bb-104--bb-105)
  belong to their clusters. The [private pilots](pilot-matrix.md)
  do not change these stock entry classifications.
- For each entry record base and candidate revisions, SDK and artifact
  versions, grants, other installed generations and expected results.
  Compare the same old and new scenarios including invalid inputs,
  cancellations, refresh counts, side effects and lost connections.
  Verify the installed app, worker and server independently. Keep
  before/after evidence on both supported Node versions.
- Link the verified merged PR or the decision maker, affected behavior,
  retained route and revisit condition for an exception. An unverified
  mapping, an unavailable dependency or a passed build is not a waiver.

## B · Core extraction (BB-105)

The contract column is a starting point in the [private catalog](../../packages/plugin-runtime/service-contracts.json),
not a claim of full coverage. AI is the [early proof](ai-callers.md).
No other domain has completed the product routing and rollback checks.
Keep sign-in, connections, recovery and the settings store in the kernel.

| BB task | Wave | Domain          | Starting contract    | Particular proof or blocker                                                                                                                                                                                                                            |
| ------- | ---: | --------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| BB-227  |    1 | AI services     | `ai-services`        | Recheck BB-209's caller audit, early bootstrap path, model catalog ordering, cancellation and persisted selection. Repeat A → rejected B → B → A on the integrated revision; only reviewed built-ins. No live model calls.                             |
| BB-228  |    1 | Remote access   | Review boundary      | Separate connected-state observations from operator-only changes. Audit app, CLI, server and host paths. Keep sign-in, connection establishment and recovery operational without plugins; decide whether any replaceable surface remains.              |
| BB-229  |    2 | Skills          | `skills`             | Separate discovery and immutable reads from installation. Exercise competing offers, scoping, invalid catalogs and rollback to the same data with a fake registry.                                                                                     |
| BB-230  |    2 | Terminals       | `terminals`          | Check open, attach, input, resize, close and stream ownership. Prove single delivery and active session handoff or require a restart. No takeover of existing sessions.                                                                                |
| BB-231  |    2 | Interactions    | `interactions`       | Exercise ID and provider binding, response ordering, forms, expiry, cancellation and exactly one resolution across a provider change. Retain pending requests or drain first.                                                                          |
| BB-232  |    3 | Environments    | `environments`       | First decouple Threads usage from placement; unknown, missing, stale or failed authority must prevent cleanup. Test claims, provisioning, manual recovery and machine removal separately. Compare retirement and teardown counts with temporary paths. |
| BB-233  |    3 | Machines        | `machines/providers` | Audit provisioning and bootstrap ownership, pending jobs, cancellation and cleanup. Never grant sign-in or session authority to a replacement. Use inert fixtures.                                                                                     |
| BB-234  |    3 | Model providers | `providers`          | Audit selection, catalogs, availability, usage and agent bridging. Exercise withdrawal, streaming termination and session continuity with scripted providers; drain before replacement if state cannot transfer.                                       |
| BB-235  |    4 | Projects        | `projects`           | Compare workspace roots, attachments, edits and resource refresh identities. Validate persistence and rollback of prior IDs with independent checkouts.                                                                                                |
| BB-236  |    4 | Hosts           | `hosts`              | Separate command authority from inventory and readiness. Check selected-machine scope, disconnected jobs, handoff and refusal on stale sessions. Keep connections and recovery in the kernel.                                                          |
| BB-237  |    5 | System settings | `system/preferences` | Route reviewed controls only. Keep the settings store and recovery in the kernel; verify old defaults, validation, notifications and rollback of reversible changes.                                                                                   |
| BB-238  |    5 | System health   | Review boundary      | Define a read-only health boundary distinct from configuration and sign-in. Test partial failure and startup without a graph. Do not add a Next status service.                                                                                        |
| BB-239  |    6 | Threads         | `threads`            | Last domain. Audit turns, queue, jobs, recovery, dispatch, CLI and UI. Require safe active-turn handoff or a drain/restart boundary. Maintain per-thread grants, single delivery and durable IDs; no fallback execution.                               |

Before wave 3, resolve the [Threads/Environments usage cycle](service-coverage.md#dependencies-and-lifetime).
Check the [manual routes](../../apps/server/src/routes/environments.ts),
[path admission](../../apps/server/src/services/environments/path-admission.ts)
and [engine](../../apps/server/src/services/environments/environment-engine.ts).
Preserve the existing [live-thread query](../../packages/db/src/data/environments.ts)
as a control. Unknown is not free. Test withdrawal during inspection and
recheck at commit; distinguish explicit machine removal from idle cleanup.
Do not turn placement and usage into mutually required service imports.

## Per-domain change record

Copy these fields into the corresponding task. Keep the default and the
prior implementation until the separate decisions below are made.

1. **Contract and wrapper:** exact signatures, grants, data owner, startup,
   unavailable and recovery behavior. Document what stays in the kernel.
2. **Routing:** inventory product jobs, controls, routes, dispatch and
   plugin readers. Link the selected binding for each. Explain remaining
   direct paths. Include a counterexample where changing the provider
   changes the product result, not just a plugin response.
3. **Standby and conformance:** compare expected answers, latency,
   in-flight work, ordering and external effect counts. Test A → rejected
   B → B → A with retention, cancellation and stale handles. Never retry
   a failed operation on another provider. Require restart or drain where
   safe handoff is not proven.
4. **Extraction:** link merged evidence for the implementation boundary.
   Document retained ownership, data compatibility and migration reversal.
   No extraction credit for a second copy of the implementation.
5. **Default and rollback:** record the approved scope, exact versions,
   operator, stop criteria, prior package, selection, settings, data
   backup and restore procedure. Exercise failure, restore and readback
   before switching. Record the agreed rollback window and results.
   Do not infer that restoring code also restores state.
6. **Retirement:** only review removal of the previous wrapper after that
   window and another recovery check. This is independent of V1 and
   compiled-reader policy. No default switch or removal is approved here.
