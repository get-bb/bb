# Plugin redesign roadmap

**Accepted plan, not release approval.** Start with the [design](design.md)
and [current SDK decisions](decisions.md). BB-92 is the initiative in BB
Tasks. Filter the BB project by `sdk-redesign` for the live backlog. These
R numbers belong to the redesign, not the earlier M6.12R experiments.

This file tracks order and acceptance criteria. Tasks track status, blockers,
pull requests and verification results. A check in the extraction matrix
requires a link to the relevant merged evidence.

## Integration branch

Target `plugin-next` for redesign work, not `main`. Keep milestone PRs
small and base dependent PRs on the layer immediately below them. Bring
`main` into the integration branch regularly and rerun compatibility checks.
A milestone is integrated only after verifying its merged tree. Keep an
isolated instance runnable for end-to-end checks. Review integration with
`main` after R8; that is not permission to switch defaults, publish or deploy.

## Starting point

At [d316e53c50](https://github.com/get-bb/bb/tree/d316e53c50a1179f437d80c488fb3ee73b1e4112)
the V1 SDK is still the default. Of 118 bundled entries, 58 use Context:
27/54 server, 26/49 app and 5/15 machine. Six servers still request
`legacy`. These numbers count entry points, not migrated component hooks
or domains routed through the proposed graph.

M7.6 landed at [ec8457ced9](https://github.com/get-bb/bb/tree/ec8457ced9):
[workers](https://github.com/get-bb/bb/pull/9955),
[PR Status](https://github.com/get-bb/bb/pull/9956) and
[Git](https://github.com/get-bb/bb/pull/9958). This brings adoption to 60/118
(27 server, 26 app, 7 machine) with five mixed servers. Pause further
preview-only conversions, not fixes or compatibility tests.
Retain BB-105 (service inversion), BB-104 (adoption) and BB-103
(compatibility and release policy) as the history and evidence for those
workstreams.

Recompute the inventory on the revision under review:

```sh
pnpm --silent plugin-sdk:migration-report --json
pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk
pnpm plugin-sdk:parity --check
```

See [parity](../plugin-sdk-parity.md) for how to interpret gaps. Refresh
this baseline with a revision, not estimates from the number of PRs.

## Milestone map

Read **After** as required evidence, not a promise of dates. R5, R6 and R7
can proceed independently after R4. Keep replay and archived consumers
green from the first change; R8 is the installed upgrade proof, not the
first time old callers are tested.

| Milestone                       | BB Tasks | After          | Exit criterion                                                                                                                             |
| ------------------------------- | -------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| R1 · Design                     | BB-204   | —              | Review the contract, decision changes, migration pause and packaging. Record dispositions before implementation.                           |
| R2 · Contracts                  | BB-205   | R1             | Two independently packed providers with different package majors satisfy the same contract; an incompatible one waits with a clear reason. |
| R3 · Graph                      | BB-206   | R2             | Built-ins and plugins resolve together. A failed dependent, stale callback or withdrawn optional binding cannot corrupt the live graph.    |
| R4 · Authoring                  | BB-207   | R2, R3         | Prove all six member kinds, whole-service grants, scoped refresh, live settings and hook semantics on the real runtime.                    |
| R5 · Machines                   | BB-208   | R3, R4         | Keep Awake addresses the right worker and survives cancellation, disconnect and replacement without duplicate commands.                    |
| R6 · Core proof                 | BB-209   | R3, R4         | Route bb and plugin callers through AI services, change provider without changing consumers, and demonstrate recovery.                     |
| R7 · Extension proof            | BB-210   | R3, R4         | An independently installed plugin uses Tasks reads, change events and two slots without a core change.                                     |
| R8 · Compatibility              | BB-211   | R3, R4, R5     | Test installed V1, compiled preview and mixed-generation entries across upgrade and rollback with BB-103.                                  |
| R9 · Coverage                   | BB-212   | R5, R6, R7, R8 | Complete the five pilots and remaining wrappers. Map every supported behavior and review each exception.                                   |
| R10 · Preview                   | BB-213   | R9             | Independently build from packaged contracts, exercise opt-in tooling and block incompatible contract changes in CI.                        |
| R11 · Release review            | BB-214   | R8, R9, R10    | Record evidence or a blocker for every launch check and a separate go/no-go decision.                                                      |
| R12 · Conversion and extraction | BB-215   | R11            | Track each remaining entry and each domain separately through verified adoption or an explicit exception.                                  |

Use small implementation tasks under the relevant milestone. Carry the
BB key and dependencies into each `[plugin-next]` PR. Record the base and
candidate commits, before/after observations, failures and remaining gaps
in Tasks. Move work from backlog to todo, in progress and in review.
Mark done only after verifying the merge and the acceptance criteria.
Link dependent PRs as a stack; a green stack is not authorization to merge.

## Two proofs before broad conversion

### R6: does bb actually use the chosen provider?

1. Wrap AI selection and execution. [Audit the callers](ai-callers.md). Distinguish the single selected registry
   from the many model implementations it can contain. Inventory server
   callers, including [availability and execution](../../packages/ai-services-plugin/src/ai-tasks.ts),
   [settings](../../apps/server/src/services/ai/ai-services-view.ts), jobs,
   app controls, SDK, CLI and plugin callers.
2. Route those callers through one binding. Use deterministic providers
   with distinguishable output and call logs. Prove core and plugins both
   reach A, then both reach B. Verify automatic, explicit and off selections,
   cancellation, timeout, unavailable states and current settings.
3. Fail a dependent during preparation. Verify callers still reach A,
   unrelated services keep running and no command executes twice. Check
   retirement, recovery and rollback after a successful switch too.
4. Exercise a real exclusive registration. Show an explicit handoff or
   a safe restart requirement, not concurrent ownership. Extract the
   implementation without changing consumers. Measure overhead on real
   call paths before considering busier domains.

### R7: can an outside author extend Tasks?

1. Start with [#9937](https://github.com/get-bb/bb/issues/9937). Ship a
   supported [Tasks export](../../packages/tasks-api/README.md) for reads, changes and app outlets. Today's
   [Tasks package](../../plugins/tasks/package.json) is private; a workspace
   import alone does not prove distribution.
2. Build Task Dependencies from a clean consumer project. Install it and
   Tasks separately. Show blockers on the detail page and a row or card
   badge. No copied schemas, internal methods, DOM edits or label writes.
3. Change, move and delete a task across two projects. Test filtered pages,
   reconnect after a missed event, duplicate-looking IDs, uninstall and
   reinstall. Verify only affected state refetches, stale links reconcile,
   slots disappear on unload and stored data survives.
4. Ask an outside author to repeat the exercise using only the documented
   API. Attach their feedback. Report outstanding feedback as outstanding,
   not as a successful external trial.

**R7 evidence, not an external endorsement.** The
[standalone example](../../examples/service-plugins/task-dependencies/README.md)
and [installed test](../../tests/integration/fake/task-dependencies.test.ts)
use separate offline packages. In a production build of the app on an
isolated server, the section rendered in compact and wide Properties, and
the same count appeared on list rows and board cards. Two blockers across
projects survived a move, removal and reinstall. Closing one reduced the
count; deleting a task removed only its link. A deletion missed while
disabled was reconciled on reactivation. With Tasks disabled the original
page was unavailable; enabling it restored the remaining link.

The browser trial exposed a missed read when the network returned but
the existing live channel stayed open. After the
[resume fix](https://github.com/get-bb/bb/pull/10002), repeating an offline
rename updated the board badge title in the same document without another
edit. The [regression test](../../apps/app/src/lib/installed-service-apps.test.tsx)
also checks a failed command isn't retried. Filtered reads and similar IDs
are covered in [projection tests](../../apps/app/src/components/plugin/ServiceApps.test.tsx),
not inferred from the browser trial. **An outside author's trial is still
outstanding.** No public package or switch to the pilot is implied.

R9 also exercises **Concurrency Limit** for dispatch and rechecks,
**Keep Awake** for machine lifetime, and **Provider Retry + Workflows**
for a shared optional contract. With **Tasks**, these are the five pilots.
Do not repeat a failed local operation over a fallback transport.

Use the [services.1 coverage report](service-coverage.md) to review R9.
It tracks V1 behaviors, remaining mixed dependencies and core routing
separately from the Context preview totals above.

## Compatibility and launch gates

Use [compatibility](compatibility.md) and [regression](regression.md)
as the controls. A new package name alone changes neither the
[engine check](../../apps/server/src/services/plugins/sdk-compat.ts) nor the
[artifact checks](../../apps/server/src/services/plugins/app-bundle.ts).

| Consumer                  | Required evidence                                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1 server and CLI         | Preserve factory shape, caller policy, wire aliases, configuration reporting and error behavior through reload.                                                  |
| V1 app                    | Preserve slot props, identity, subscriptions and cache behavior with the old caller.                                                                             |
| Archived V1 and preview   | Run all six historical SDK fixtures without rebuilding them. Preserve string bindings, events and grants; do not grant old decision-only listeners new commands. |
| Installed packages        | Exercise stale server fallback, unchanged app chunks, worker metadata and digest checks, and mismatched versions. Never relabel a bundle to pass validation.     |
| Partially migrated plugin | Upgrade one entry at a time and roll back on a real server, browser and machine. Retain plugin IDs, settings and storage.                                        |

### Source migration is separate from running old bundles

At R10, test `bb plugin new` in an opt-in preview and a dry run of the
proposed `bb plugin migrate`. Use the same packaged examples in the CLI
guide, docs and tests. Keep the stable scaffold as the default until
promotion is approved.

- Translate known imports, runtime entry points and wire aliases mechanically
  where the mapping is unambiguous. Review new grants before applying them.
- Flag discovery that needs a registry, settings that require restart, and
  tag or channel changes that need an author to choose state versus events.
  Never silently widen access or replay a command during migration.
- Validate the result against its original behavior. Running archived
  artifacts tests the adapters; it does not prove a source migration works.
  Review preview source notice separately from binary support.

### Release checklist

See the [R11 evidence and pending decisions](release-review.md). Passing a
bounded check does not resolve the remaining launch blockers.

At R11 record **pass, blocked or explicitly reviewed exception** with
evidence for each gate. These are not automatic release instructions.

- [ ] Account for every V1 behavior, including all remaining mixed entries.
      Keep the stable path while a replacement remains experimental.
- [ ] Match the same scenarios before and after, including refusals,
      cancellation, refresh counts and side effects. Pass archived and
      installed upgrade and rollback exercises.
- [ ] Pass both proofs and all five pilots; publish conformance tests and
      caller audits for replaceable core services. Review performance and
      the limits of hot replacement.
- [ ] Verify npm ownership, contract-only exports and prerelease packaging.
      CI rejects a breaking stable contract change without a major bump.
      Conformance tests cover semantics that schema comparison cannot.
- [ ] Test creation, migration and recovery via the UI, SDK, CLI and guide.
      Decide stable versus experimental exports. Require separate approval
      for publication, default scaffolding changes and deployment.
- [ ] Decide support and deprecation windows with BB-103. The proposed V1
      minimum is the next major **and** 12 months after notice, whichever is
      later. This plan starts no clock and retires no artifact reader.

## Extraction matrix

See [R12 work and rollback records](adoption-tracks.md) for the task
assigned to each entry and each domain. A task is not a completed gate.

**Track A: convert entries.** Use the generated inventory with BB-104.
Split work by dependency cluster and test mixed versions. An entry that
no longer requests `legacy` may still contain old query hooks.

**Track B: move implementations.** Use the matrix below, independently of
Track A. R6 is the early exception to the later extraction work. Rows are
not claims about current bridge coverage. A dash means no redesign proof
has been recorded. Split grouped rows as domains move independently.

¹ AI replacement is a two-generation test of reviewed built-ins. It does
not let an installed package replace a core service. See the
[caller audit and measurements](ai-callers.md#extraction-and-rollback).

| Order | Domain                                  | Contract | Wrapped | Routed | Extracted | Replaceable |
| ----- | --------------------------------------- | -------- | ------- | ------ | --------- | ----------- |
| 1     | [AI services (R6)](ai-callers.md)       | private  | #9990   | #9991  | built-in  | tested¹     |
| 1     | Remote access                           | —        | —       | —      | —         | —           |
| 2     | Skills, terminals, interactions         | —        | —       | —      | —         | —           |
| 3     | Environments, machines, model providers | —        | —       | —      | —         | —           |
| 4     | Projects, hosts                         | —        | —       | —      | —         | —           |
| 5     | System settings and system health       | —        | —       | —      | —         | —           |
| 6     | Threads                                 | —        | —       | —      | —         | —           |

- **Contract:** portable, versioned export with a behavior suite.
- **Wrapped:** the graph exposes today's implementation to plugins.
- **Routed:** core uses the same binding. Check routes, controls, jobs and
  dispatch, not just references in the plugin loader.
- **Extracted:** the implementation lives in a plugin behind that contract.
- **Replaceable:** routed callers pass conformance, state continuity and
  recovery tests with another provider. Extraction is neither necessary
  nor sufficient. Record any restart requirement.

Before step 3, break the Threads/Environments cycle. For example, let
Environments ask whether a resource is in use, with a safe answer when a
required listener is missing. Keep connections, sign-in, recovery and the
settings store in the kernel. System health is not a new configuration
status service. Leave Threads until last; defer live swaps until active
turns can be handed off safely.

For each domain, compare the wrapper and candidate against the same
recorded scenarios. Introduce the candidate on standby, verify rollback,
then review the default switch separately. Remove the wrapper only after
a tested rollback window. That decision is independent of V1 support.
