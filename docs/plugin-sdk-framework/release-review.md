# R11 · 1.0 readiness review

**Recommendation: hold. Owner decision: pending.** BB-214 / BB-103.
The private candidate can be tested. It is not a release, a change to
the default generator or permission to replace a running service. No
exception, retirement date or rollback window has been approved.

Scope: BB-92, R2–R10 through [181fa36dc4](https://github.com/get-bb/bb/commit/181fa36dc407a02adcd82c172ba371246c21b207) on the review branches based on
[feac1ee3f2](https://github.com/get-bb/bb/commit/feac1ee3f2bd688486932c96b30e91faefe5bd5f).
The controls are SDK 0.6.331 and its historical readers. The candidate
is `services.1`, not a major bump of that SDK. Review the tested trees
in the milestone tasks. Recheck the exact **merged** tree before a release;
the inventory below is not a claim about the integration branch.

## Evidence against the [launch checklist](roadmap.md#release-checklist)

“Pass” means a bounded, reproducible engineering check. The task identifies
who must supply the evidence, not a person who has signed off. A blocked
item needs either the missing proof or a recorded, scoped owner decision.

| Gate                                   | Finding and next action                                                                                                                                                                                                                                                                                                                                                                                                                           | Evidence owner                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Account for V1 behavior                | **Pass: inventory only.** 391 paths classified. **Blocked: parity.** 260 with implementation evidence, 41 narrower behaviors and 90 policy questions. Resolve each [limitation and proposal](service-coverage.md) or explicitly retain its prior path. Do not treat a missing grant as authorization to add it.                                                                                                                                   | BB-212, SDK maintainers                 |
| First-party consumers                  | **Blocked.** 60/118 entries use the older Context preview (27 server, 26 app, 7 worker). Five servers still request legacy: Account Pool, Simple Notes, Git, MCP Gateway and Workflows. Audit [their grants](service-coverage.md#five-mixed-servers-bb-104--bb-105) and remaining component hooks. This is not a count of services conversions.                                                                                                   | BB-104, package maintainers             |
| Behavior and old bundles               | **Pass: existing controls.** 243 matching [replay observations](regression.md#comparing-behavior) per Node 22/24 run against the base, plus the six [frozen SDK archives](regression.md#archived-consumers). Keep original expected results as well as equality. New conversions still need their own comparisons.                                                                                                                                | BB-103, runtime maintainers             |
| Installed upgrade and recovery         | **Pass: current formats.** [Path and managed upgrades](compatibility.md#installed-files) mix server, app, worker and frozen callers. Refused worker digest restores the prior package and state. **Blocked: actual 1.0 transition.** The current SDK major and artifact gates need an approved bridge with the same installed proof.                                                                                                              | BB-211, loader maintainers              |
| Core replacement                       | **Pass: bounded AI proof.** [Caller audit and rollback](ai-callers.md) includes refused B, cancellation, stale handles and B → A with persisted choices. **Blocked for other domains.** [Routing](pilot-matrix.md#routing-and-extraction): 4 product paths, 2 dispatch paths, 385 without routing proof.                                                                                                                                          | BB-209 / BB-105, domain maintainers     |
| Independent extension                  | **Pass: internal trial.** [Task Dependencies](roadmap.md#r7-can-an-outside-author-extend-tasks) installs separately, uses the two outlets, and reconciles missed events. **Blocked: outside feedback.** Attach a documented author trial to [#9937](https://github.com/get-bb/bb/issues/9937) before claiming external validation.                                                                                                                | BB-210, Tasks maintainers               |
| Five pilots                            | **Pass: private comparisons.** [Matrix and installed fixtures](pilot-matrix.md#what-was-compared) cover Tasks, Concurrency Limit, Keep Awake, Provider Retry and Workflows. No stock switch. The Tasks owner still uses a narrow V1 bridge.                                                                                                                                                                                                       | BB-212, pilot maintainers               |
| Cost and lifetime                      | **Pass: current [regression budgets](regression.md#migration-and-performance-budgets).** [Local AI measurements](ai-callers.md#local-cost) cover deterministic calls, not network, inference or load. **Blocked:** agree on target workloads, latency and turnover budgets before broader replacement. No live handoff of active turns.                                                                                                           | BB-105, performance review required     |
| Contracts and behavior                 | **Pass: prerelease mechanism.** [Base comparison and negative cases](service-preview.md#check-a-changed-contract) check 162 private service bindings. [AI conformance](../../apps/server/test/ai/ai-routing.test.ts) tests what schema hashes cannot. **Blocked:** no published services baseline. Pin approved release catalogs; require type and behavior tests for local signatures, slots, grants and side effects.                           | BB-213, API maintainers                 |
| Setup, migration and operator recovery | **Pass: private workflow.** [Packed starter](../../tests/integration/fake/service-starter.test.ts), [read-only source planner](../../apps/cli/src/__tests__/plugin-service-migration.test.ts) and [recovery guide](service-preview.md#recover). The CLI, SDK and settings page agree on waiting, selection and restart. **Blocked:** the planner is not an automatic conversion or proof of parity. Require a source replay before each adoption. | BB-213 / BB-104, author tooling         |
| Package ownership and public surface   | **Blocked.** Both [author](../../packages/plugin/package.json) and [Tasks](../../packages/tasks-api/package.json) packages remain private at 0.0.0-next.0. [Independent offline packs](../../packages/tasks-api/test/packed.test.ts) work without React or a server installation. That does not establish registry ownership. Confirm scope control, names, peer versions, publishing rights, release contents and support owners for both.       | BB-213, registry owner needed           |
| Release and support policy             | **Blocked.** Review the independent decisions below. Keep existing loaders, default scaffolding and support until ratified.                                                                                                                                                                                                                                                                                                                       | BB-214 / BB-103, product and SDK owners |

## Decisions for reviewers

1. **Surface.** Keep V1 available and `--next` opt-in. Treat the entire
   private generation, test helpers, and experimental owner controls as
   experimental. Review each contract and subpath before naming a stable
   subset. Exclude internal observations and privileged host adapters from
   the proposed supported surface. Keep the contract-only entry points
   free of server and UI imports. Recheck the final packed exports.
2. **Replacement.** Keep core names reserved. Only the reviewed AI
   built-ins have replacement evidence. Keep Remote Access, Skills,
   Terminals, Interactions, Environments, Machines, Model Providers,
   Projects, Hosts, System Settings, System Health and Threads on their
   current implementations. Review candidates separately using the
   [domain matrix](roadmap.md#extraction-matrix). Installation and a
   matching schema confer no core replacement authority. Keep connections,
   sign-in, recovery and the settings store in the kernel.
3. **Support.** Decide the [proposed windows](compatibility.md#proposed-support-and-deprecation-windows)
   separately for preview source, stable source, installed bundles and
   artifact readers. The proposal is at least one published SDK release
   of notice for incompatible preview source changes. V1 retirement would
   require the next major **and** at least 12 months after notice, whichever
   is later. Keep compiled previews working independently of source notice.
   No clock starts with this review.
4. **Rollout.** Record separate decisions for prerelease publication,
   stable promotion, generator and documentation defaults, deployment,
   provider defaults, wrapper removal and artifact retirement. For each,
   record the reviewer, exact revision and package versions, evidence,
   scope, unresolved risks, rollback owner, tested restore path and review
   date. An approval for one does not authorize any other action.

## Recheck a candidate

Run the [inventory](roadmap.md#starting-point), [service coverage](service-coverage.md)
and [contract comparison](service-preview.md#check-a-changed-contract).
Repeat the archive, replay, installed upgrade and pilot tests on both Node
versions. Confirm the precise head, complete CI workflow, unresolved
reviews and merged tree. Record mismatches, not just pass counts. A
release exception must name the behavior, affected callers, existing safe
path, decision maker and revisit condition. **None are recorded here.**
