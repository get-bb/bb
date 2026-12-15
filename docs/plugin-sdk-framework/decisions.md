# Plugin SDK Next decisions

Use these decisions when planning a migration, not just when reviewing its
code. A reference to a V1 method tells us **which behavior to preserve**,
not which name to add to Next. See [authoring](authoring.md) for examples
and [parity](../plugin-sdk-parity.md) for how to read the inventory.

If a proposal conflicts with a decision, flag the conflict and get agreement
before changing direction. Record what supersedes it, why, and the checks
for the new behavior in the same change. An old example or an unmapped row
is not a reversal.

## Redesign direction (BB-204, accepted)

[Design](design.md) and [roadmap](roadmap.md) accepted in
[#9961](https://github.com/get-bb/bb/pull/9961). The table applies to
the **new generation only**. V1 and the shipped Context preview keep
the six rules below, including their narrower grants and compiled
bindings. Adoption requires the evidence in the last column.

Resolve by versioned contract instead of provider ID so core and plugins
can use the same binding. Allow only reviewed built-in replacements for
core initially. Wrap core before extraction, but route bb's own callers
before claiming replaceability. Pause preview-only conversions after M7.6.
Target a separate prerelease package, subject to name and compatibility
checks. This is not approval to publish, deploy or change defaults.

| Current decision  | Accepted direction for the new API                                                                                                                                              | Evidence before adoption                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1 · Services      | Keep RPC private. Replace owner-derived routing, explicit remote clients and discovery with injected contracts, selected providers and registries.                              | R2–R3 and R6: version matching, caller identity, replacement, rollback and no duplicate writes.             |
| 2 · Grants        | Inject the whole public service for the runtime, including listeners. Reserve emit, hook dispatch and refresh for the provider. Keep existing narrower grants on old entries.   | R3–R4 and R8: reject untyped undeclared access and retired handles; show old listeners gain no new rights.  |
| 3 · Intent        | Declare hooks and slots on the owning contract. Keep `ctx.on` and provider-defined decision order. Derive state refresh paths from the member and optional ID, not event names. | R4 and R7: dispatch ordering, scoped cleanup, `list/proj_123` across filters, reconnect and outlet removal. |
| 4 · IDs           | Keep direct IDs; address a machine operation by host ID first.                                                                                                                  | R5: isolate calls and cancellation across two machines.                                                     |
| 5 · Configuration | Prefer required settings and live changes. No new `ctx.status`.                                                                                                                 | R4 and R8: invalid values, waiting and V1 setup behavior.                                                   |
| 6 · Compatibility | Keep the replay requirement. Evaluate a separate package and generation-aware adapters, not a version bump in place.                                                            | R8–R11: unmodified archives, installed upgrades, rollback and a separate release decision.                  |

## 1. Provide services, not an RPC API

Use one `defineService` contract. The owner uses `ctx.provide`; a known
consumer injects the service and calls it directly. For example, migrate
`bb.rpc.register` to service provision, **not** to `ctx.rpc.register`.
The app can call `ctx.tally.add(input)` without constructing an RPC client.

RPC is the transport. Explicitly declare which methods can cross a runtime
boundary and validate their inputs and outputs. Keep local methods private.
Use `ctx.remote.connect(service)` for an intentional remote call or
`ctx.discover(service)` for unknown owners. Neither needs a second service
definition. Never retry a failed local call over RPC: that could execute
one command twice.

**Checks:** [public API inventory tests][surface] and
[service projection tests][services] cover the authoring surface, wire
aliases, validation, caller identity and local versus remote calls.

## 2. Grant only what the entry declares

Keep product services out of the base Context. Inject capabilities
explicitly, including `legacy` during migration. Enforce grants at runtime
as well as in TypeScript. A listener for `thread/beforePurge` gets neither
thread commands nor the right to emit that event. A replaced plugin must
not retain authority through a saved callback.

**Checks:** [untyped entry tests][grants] and [decision listener tests][listeners]
exercise missing grants, owner retirement and failed activation.

## 3. Distinguish calls, state and events

Call a service for an operation addressed to one owner. Use observable
state for a value that must be correct after reconnect. Use `ctx.on` or
`ctx.once` for occurrences, decisions and contributions; the owner controls
delivery order and how answers count. Do not create a separate hooks
namespace or use broadcast as discovery, a state store or a command bus.

Keep the original scope. A settings change belongs to its definition, a
worker exit to its worker. Do not move those callbacks to a global event
that loses the filter or outlives the owner.

**Checks:** the [dispatch inventory](dispatch-inventory.md) lists the
scopes. [Resource change tests][changes] cover filtering and teardown;
[dispatch tests][serial] compare ordering and stopping rules with Cordis.

## 4. Pass resource IDs to operations

For threads, projects, environments, hosts, providers and terminals,
pass the ID first: `ctx.threads.send(id, input)` or
`useObserve(ctx.threads.observe(id))`. Do not reintroduce `byId()` handles
or keep two authoring styles. An ID is sufficient to address the resource;
it is not a snapshot. Keep collection operations distinct when they read
different data, such as workspace and per-thread queues.

**Checks:** [public API inventory tests][surface] reject `byId`; the
[resource replay and compiled consumers](regression.md) exercise both
the migrated calls and the old bundle bindings.

## 5. Keep configuration status on V1

Do not add a Next `status` service to mirror `bb.status.needsConfiguration`.
First evaluate settings validation and plugin-owned setup UI. Keep the V1
path available where needed. An unmapped status row is not a request to
expose another capability.

**Checks:** [identity and install tests][identity] verify the absence of
`ctx.status` in both types and runtime. The [inventory tests][surface]
also check the export and the V1 decision.

## 6. Prove compatibility, not just coverage

Next is opt-in per entry. Keep V1 and already compiled bundles working;
do not make authors recompile to prove compatibility. This does not require
keeping obsolete preview syntax in new source. A migrated entry must
preserve user-facing behavior except for explicitly approved changes.
A mapped API or a passing typecheck alone cannot show that.

**Checks:** follow the [regression procedure](regression.md). Compare the
same scenario before and after, assert the expected result independently,
and run the archived bundles without rebuilding them. Include evidence
and any remaining gaps in the PR. Check the [support matrix](compatibility.md)
before changing loader, artifact or release policy.

[surface]: ../../packages/plugin-sdk/scripts/api-parity.test.mjs
[services]: ../../packages/plugin-sdk/src/testing/__tests__/service.test.ts
[grants]: ../../packages/plugin-sdk/src/testing/__tests__/next.test.ts
[listeners]: ../../packages/plugin-sdk/src/testing/__tests__/next-hooks.test.ts
[changes]: ../../packages/plugin-sdk/src/testing/__tests__/next-changes.test.ts
[serial]: ../../tests/cordis-trial/serial.test.ts
[identity]: ../../packages/plugin-sdk/src/testing/__tests__/next-install.test.ts
