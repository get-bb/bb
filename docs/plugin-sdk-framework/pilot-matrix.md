# Five service pilots and the routing boundary

BB-212 · R9 review snapshot, not a release decision. All five are private
builds. The bundled entries remain the control. They do not switch to the
new contracts when these tests pass.

## Dependency graph

Read each row as a consumer pointing to its requirements. Match them to
offers in the last column. Requirements not offered here come from the
host. App reads of server contracts use projections; machine calls are
addressed by host ID. An optional edge is a live binding, not a request
to find another plugin after a failure.

| Pilot             | Runtime | Required                                                                  | Optional                 | Offers                                           |
| ----------------- | ------- | ------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------ |
| Concurrency Limit | server  | background, cli, concurrency-limit/capacity, hosts, storage/kv, threads   | —                        | concurrency-limit/limits                         |
| Concurrency Limit | host    | —                                                                         | —                        | concurrency-limit/capacity                       |
| Concurrency Limit | app     | concurrency-limit/limits, settings/view                                   | —                        | —                                                |
| Keep Awake        | server  | background, cli, hosts, keep-awake/machine, storage/kv                    | —                        | keep-awake/configuration                         |
| Keep Awake        | host    | —                                                                         | —                        | keep-awake/machine                               |
| Keep Awake        | app     | keep-awake/configuration, settings/view                                   | —                        | —                                                |
| Tasks             | server  | —                                                                         | —                        | tasks                                            |
| Tasks             | app     | —                                                                         | —                        | tasks/view                                       |
| Provider Retry    | server  | cli, storage/kv, threads                                                  | —                        | provider-retry/decisions, provider-retry/routing |
| Workflows         | server  | agents, background, cli, environments, files, providers, storage, threads | provider-retry/decisions | workflows/runs                                   |
| Workflows         | app     | threads/view, workflows/runs                                              | —                        | —                                                |

The [matrix check](../../packages/plugin-pilots/test/matrix.test.ts)
compares these rows with the declarations used to build the pilots. It
also compares the Workflows requirement (including its range) to the
shared decision declaration and checks the Provider Retry offer. The [installed graph](../../apps/server/src/services/plugins/plugin-runtime.ts),
not this table, validates compatibility, selected owner and generation.

Tasks uses the explicit [V1 owner bridge](../../packages/plugin-pilots/tasks/build.ts).
Empty import columns do not mean that the V1 owner has no dependencies.
[Task Dependencies](../../examples/service-plugins/task-dependencies/server.ts)
requires `tasks` and `storage/kv` and offers its own link operations. Its
[app](../../examples/service-plugins/task-dependencies/app.tsx) injects that
contract and `tasks/view`. Neither receives a V1 owner grant. The separate
[Account Pool probe](../../packages/plugin-pilots/retry/account-routing.ts)
imports `threads` and `storage/kv` and optionally contributes to
`provider-retry/routing`. It is not a conversion of the stock pool.

## What was compared

- [Concurrency Limit](../../tests/integration/fake/concurrency-services.test.ts):
  compare the preview and installed service policy, host capacity,
  global and per-machine limits, recheck on idle, one delivery per turn
  and restored configuration after rollback.
- [Keep Awake](../../tests/integration/fake/keep-awake-services.test.ts):
  check CLI and settings against the same host selection. Terminate a
  worker, reconnect, and count acquisitions and releases. The assertion
  recorder replaces OS power effects, not the machine lifecycle.
- [Tasks](../../tests/integration/fake/tasks-services.test.ts): compare V1
  writes with typed reads of the same SQLite rows across moves and
  reactivation. The [independent extension](../../tests/integration/fake/task-dependencies.test.ts)
  checks edge ownership and missed deletes. [Browser evidence](roadmap.md#two-proofs-before-broad-conversion)
  is internal, not feedback from an outside author.
- [Provider Retry](../../tests/integration/fake/retry-services.test.ts):
  compare decisions, wait limits and the persisted queue across an
  upgrade and rollback. [Scripted Account Pool](../../tests/integration/fake/account-routing.test.ts)
  covers refusal, withdrawal and reattachment without real accounts.
- [Workflows](../../tests/integration/fake/workflow-worker.test.ts):
  run the stock scripts, interrupt and recover without repeating a
  completed child, and compare tools and output across generations.
  The [handoff](../../tests/integration/fake/workflow-handoff.test.ts)
  distinguishes a pending answer, refusal, loss and explicit re-selection.
  A failed decision read is not a second queue or child command.

## Routing and extraction

Run `pnpm --silent plugin-sdk:parity --services` for the per-path matrix,
evidence files, limitations, proposed reviews and mixed dependencies.
The counts below are for the R9 candidate, not the older Context preview.

- **4 tested product paths**: AI listing, selection, testing and voice
  transcription. See [caller audit](ai-callers.md) and
  [replacement tests](../../apps/server/test/ai/ai-routing.test.ts).
- **2 dispatch paths**: hook registration and queue recheck. Real dispatch
  does not imply replacement of the Threads engine.
- **385 not proven**: no product routing credit. This includes scoped
  infrastructure and paths with no intended replacement. A plugin using a
  wrapper does not show that bb would follow a new provider.

No new core replacement is authorized. Before extracting environments,
break the [two-way dependency](service-coverage.md#dependencies-and-lifetime)
and verify that a failed or withdrawn usage check blocks cleanup. Keep
Threads last. See the [domain matrix](roadmap.md#extraction-matrix).
The five [mixed servers](service-coverage.md#five-mixed-servers-bb-104--bb-105)
remain explicit migration work, not exclusions.

## Release review

Of 391 paths, **260 have implementation evidence, 41 are partial and
90 await policy review**. For a partial path read `limitation` alongside
`test`. For a policy question read `review.reason` and `review.reference`;
there is no implementation claim. Keep V1 available where the new
contract cannot preserve behavior. Any new unclassified behavior, stale
limitation, changed mixed dependency or missing evidence file must be
resolved in review. The [compatibility matrix](compatibility.md) and
[replay checks](regression.md) remain separate requirements.
