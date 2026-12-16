# Private service pilots

These entries use the unpublished `@get-bb/plugin` workspace. Keep them out
of the official catalog and distributable built-ins: a copy of the shipping
plugin must still work with just its public SDK and registry dependencies.

## Usage sources

The [private registry](usage/server.ts) serves one [contract](usage/api.ts)
at a time. Installations that inject `UsageSources` can read usage data
and contribute a pair of hooks. Only request this grant if both are
appropriate. Readiness checks the declarations, not account availability.
The installation ID comes from the graph, not the hook output.

- `ctx.on("usage/sources/inventory", ...)` returns a resource list.
  IDs must be unique **within** the source.
- `ctx.on("usage/sources/measurement", ...)` takes `{ resourceId, refresh }`
  and returns one measurement, including the original observation time.
- `await ctx.usageSources.list()` lists contributors in installation ID
  order without executing either hook. Expect `ready`, `incomplete` or
  `duplicate`. Pick a ready source, then call
  `await ctx.usageSources.resources(pluginId)` and
  `await ctx.usageSources.get(pluginId, { resourceId, refresh: false })`.

Each request targets only that installation. The registry limits the wait
to 45 seconds; it cannot forcibly stop a hook. A timed-out or failed refresh
is not repeated. The [installed check](../../tests/integration/fake/usage-registry.test.ts)
uses synthetic measurements. This does not switch the stock Provider Usage
plugin, its cache or its account sources to the pilot.

## Concurrency Limit

[buildConcurrency](concurrency/build.ts) builds either the preview or
the service server, app and host into a **new directory**. Do not
install the pilot alongside the stock limit: both answer dispatch.

- The [policy](../../plugins/concurrency-limit/policy.ts) owns the CLI,
  limits, cached capacities, retry loop and dispatch decision. Both
  entries retain `configuration` and `host-capacities` under the same
  installed ID. The [service server](concurrency/server.ts) uses
  `Threads` for decisions and rechecks, `Hosts` for lifecycle and
  `concurrency-limit/capacity` for each machine. Both servers register
  `capacity-detector` with the same supervisor. The host-change listener
  belongs to one attempt and is removed before a restart.
- The [app](concurrency/app.tsx) uses the same form and validation.
  The [machine](concurrency/host.ts) reads Node's available parallelism;
  it does not retain a worker.
- The [installed test](../../tests/integration/fake/concurrency-services.test.ts)
  uses only the fake provider. It checks the same queued row, wait reasons,
  one start and completion per release, a second thread waking on idle,
  validation and rollback. The host and global waits share a plugin ID:
  allow for core's one-second requeue pacing between rechecks.

```sh
pnpm exec turbo run test --filter=bb-plugin-concurrency-limit --filter=@bb/plugin-pilots
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/concurrency-services.test.ts
```

For the browser trial, open `/settings/plugins/concurrency-limit-pilot`,
pause in the preview with overall zero, and replace it with the service
build. With a fake turn queued, set the host limit to zero, then
`bb concurrency-limit global 3`. The wait moved from all hosts to the
selected host. Entering 10001 did not change the saved limit. Clearing
the field restored automatic capacity and released exactly one turn.
The restored preview showed overall three and the same processor count
without reloading the page.

## Provider Retry

[buildRetry](retry/build.ts) builds the preview fork or the private service
server in a **new directory** under the same installed ID,
`provider-retry-pilot`. Never run two automatic retry policies together.

- The stock and private entries share [the handler](../../plugins/provider-retry/src/retry-handler.ts),
  wait limits, diagnostic format and command parser. Wait for the retry
  command to succeed before recording a scheduled decision. Only the
  request ID and the decision kind and reason cross `RetryDecisions`.
- A routing contributor injects `RetryRouting` and answers
  `ctx.on("provider-retry/routing/availability", …)` with `not-routed`,
  `ready`, `blocked` or `unavailable`. The owner visits contributors in
  plugin ID order, not graph activation order. Each read has five seconds.
  A broken source counts as unavailable unless a later source claims
  the request. A stale local limit snapshot cannot override a refusal.
  The pilot does not discover V1 sources. Keep using the preview with
  stock Account Pool until it contributes to this hook.
- The [installed comparison](../../tests/integration/fake/retry-services.test.ts)
  seeds failed turns in a disposable server with a fake provider. An
  eight-hour reset exceeds the default; raising the limit permits one
  scheduled retry. Compare the durable row, `status`, `explain`, help,
  cancellation, and saved wait across preview → services → preview.
  The [graph tests](test/retry-service.test.ts) separately exercise
  multiple contributors and the optional Workflows decision reader.

```sh
pnpm exec turbo run test --filter=bb-plugin-provider-retry --filter=@bb/plugin-pilots
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/retry-services.test.ts
```

### Account Pool routing

[accountRouting](retry/account-routing.ts) is the contribution only. It
follows RetryRouting optionally, using the same [route and family
policy](../../plugins/account-pool/src/retry-routing.ts) as the old entry.
A route belongs to the contributing install. Without a valid route, skip
both the model and the hub. For a routed failure, require the model from
the matching latest turn, never the current default. A superseded request
means unavailable. Withdrawal during lookup must not query the hub.

The [installed comparison](../../tests/integration/fake/account-routing.test.ts)
seeds disposable route keys and uses a scripted hub, not real accounts.
It pairs the historical registration with the preview and the hook with
the service generation. Disable retry first when swapping the pair.
Test a shorter pooled reset, a refusal despite local quota data, absent
and invalid routes, reattachment of either side, and rollback with the
same queued rows. This does not migrate the account store, provider
environment or credential handling. Do not mix entry generations.

## Workflows source preparation

[workflowInputs](retry/inputs.ts) binds the stock resolver and validator
to Threads, Environments, Files and Providers. It needs no agent session,
database or command grants. The [installed comparison](../../tests/integration/fake/workflow-inputs.test.ts)
loads both generations against a temporary folder and the scripted model
catalog. It resolves a named, relative and inline source, and rejects
mismatched projects, outside paths, unknown models, missing providers and
unsupported reasoning. No workflow script is executed by validation.

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/workflow-inputs.test.ts
```

## Workflows retry handoff

[workflowHandoff](retry/handoff.ts) injects Threads 1.2 and follows the
optional decision provider. It runs the [stock policy and polling loop](../../plugins/workflows/src/handoff-policy.ts)
with a different source of reads. Missing or archived workers do not
need a decision. A queued retry keeps the existing worker, even when
the decision provider disappears. A final decline for the matching
request stops the attempt. An unmatched decision waits up to a minute;
a failed read is not an absent provider.

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/workflow-handoff.test.ts
pnpm exec turbo run test --filter=bb-plugin-workflows --filter=@bb/plugin-pilots
```

The [settings](retry/settings.ts) reuse all six Workflows defaults and
integer ranges. The installed test also checks live edits, rejection of
a whole patch when one value is invalid, and reset. This exercises the
new descriptors, not V1 configuration status or recovery of old runs.

The same integration file also installs a storage-only preview fixture,
the service handoff and the preview again. It shares the [real migrations
and query code](../../plugins/workflows/src/data.ts). It creates two
runs, recovers an interrupted claim, cancels one and confirms the other
is still claimed on rollback. Neither retired handle can read or cancel
work. No agent executes in this store comparison.

The first test builds the handoff entry with a test observer. It
installs Provider Retry separately and selects a refusing provider,
then restores the original. There is no product command for the
observer. The second exercises the full stock worker with simulated
children. The installed check does not run that whole worker or grant
the Workflows pilot its old ambient API.

## Installed Workflows worker

[worker.ts](retry/worker.ts) installs the same QuickJS worker and CLI as
the preview. It obtains thread, workspace and provider operations from
the graph, registers a named background service and uses scoped SQLite.
The preview keeps its [SDK adapter](../../plugins/workflows/src/preview-worker.ts).
Only its own entry needs the old API. Neither the installer nor validation
runs arbitrary user scripts in these checks.

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/workflow-worker.test.ts
```

This [test](../../tests/integration/fake/workflow-worker.test.ts) executes
fixed scripts against a disposable scripted provider. It calls the same
installed CLI before and after upgrade, resumes a completed result, checks
a fresh child, switches a refusing optional provider back to Provider Retry
and interrupts a held child. The background attempt checkpoints the
interrupted run and requests the child stop before withdrawal. Restart
claims the run again; cancelling it twice changes it only once. Rollback
can still inspect all five runs. The same suite compares the two agent
tools, per-thread skill and schema selection, and the installed app
bindings. A wrong structured value is repairable by the same worker.

## Installed Workflows UI

The [service app](retry/app.tsx) injects `ThreadView` and `WorkflowRuns`.
The [preview entry](../../plugins/workflows/src/app.tsx) keeps its
original slot registrations and grouped reads. Both use [the same
components](../../plugins/workflows/src/surfaces.tsx), including stale
data on refresh failure, run ID validation and one stop button.

To repeat the browser check, build the host app and use the integration
harness with its static directory and scripted provider. Use the
[worker fixture](../../tests/integration/helpers/workflow-fixture.ts)
and a fresh folder per generation. Keep one install ID
(`workflow-worker-pilot`) and one browser document. Do not run the
stock worker beside the pilot.

1. Build `workflow-worker-preview` with the preview app. Use the CLI
   on a ready fake thread to start a fixed script with a held child.
   Have the echo provider return the actual run's preview directive on
   its own line. Check the card and open the panel from the banner.
2. Disable, swap in `workflow-worker` with `worker.services` and
   `describeServices(appServices)` from [runs.ts](retry/runs.ts),
   and re-enable. The original panel should show the recovered run.
   Reopen from the message card and follow the agent to the new child.
3. Go back and start a second run. Expand the two-run stack. Stop
   the first in its panel; only the second should remain in the banner.
   Open that run from the banner.
4. Disconnect the browser and stop the second run by CLI. A failed
   refresh should retain the existing card. Reconnect without making
   another edit. Both cards and the panel should now show Cancelled.
5. Restore the preview pair. In the trial the original app hash and
   both histories returned, the second tab stayed selected and the
   CLI reported one delivered notification per run. No real model or
   user data was involved.

## Keep Awake

The [server](keep-awake/server.ts) injects `Hosts`, `StorageKv`, `Cli` and
`keep-awake/machine`. It runs the [same policy](../../plugins/keep-awake/reconcile.ts)
as the shipping plugin, with one extra read before deciding whether to write.
A worker can have requested a hold while its child is restarting. In that
case the server should leave the supervisor alone unless the user changed
the selection. If a write loses its reply, the next pass reads the current
request; the transport never resends a command.

The [worker](keep-awake/worker.ts) runs the [same controller](../../plugins/keep-awake/controller.ts).
It owns a single lease and power assertion for its generation. Only its
paired server can set the hold. Disconnects do not remove a service.
A reconnect requests a fresh pass; an unexpected exit schedules one with
backoff. Stopping the plugin cancels the loop and disposes the workers.

The [app](keep-awake/app.tsx) injects the host's `SettingsView` and the
server's `Configuration`, not the power controller. The [controls](../../plugins/keep-awake/settings.tsx)
and [serialized save queue](../../plugins/keep-awake/model.ts) are shared.
The preview and service versions register `desired-state-reconciler`.
The attempt owns its host listener. Machine exit notification belongs to
the server generation and is separate from a reconciler restart.

The preview fork uses its own prefix for both remote and local services.
The original plugin still uses `keep-awake`.

In a disposable two-daemon browser trial, open
`/settings/plugins/keep-awake-pilot` and leave it open:

1. Install the preview pair with journal adapters. Select one machine
   from the CLI and enable Keep Awake from the page. Check CLI status.
2. Replace the pair with the service build below. The same selection
   should remain checked. Select the other machine from the CLI, then
   choose All hosts on the page. Restart one daemon.
3. Take the browser offline, select just the first machine via the CLI,
   and return online. The selection should update without another write.
4. Restore the preview pair. Check that only one section is visible
   and disable the hold. The trial recorded six holds, each with a
   matching release, without a document reload or real OS request.

### Reproduce the pilot

From a prepared checkout, run:

```sh
pnpm exec turbo run test --filter=@bb/integration-tests -- fake/keep-awake-services.test.ts
pnpm exec turbo run test --filter=bb-plugin-keep-awake
```

The first command installs real bundles on disposable servers and uses
real daemon workers. Only the platform process adapter is replaced with
a journal. It also compares the original CLI help, refusal and status with
the same commands on the new server. The second tests the shipping preview UI, CLI, worker and
policy, including fake macOS and Windows process adapters.

[buildKeepAwake](keep-awake/build.ts) takes a **new directory** and the
target bb version. By default it builds the service app, server and worker. Its
private package ID is `keep-awake-pilot`, not the reserved `keep-awake`.
Never install a second power controller alongside the shipping plugin.
For a disposable test, select the server and worker generation at build time. The app follows the server.
The preview uses the same configuration methods with the fork owner.
Both generations keep the same `configuration` key under that owner.
Disable before replacing the pair. A service server waits for a missing
machine contract; a preview server paired with a service worker is refused
before activation. Restore the original pair and enable to roll back.

The services pair uses the existing Installed Plugins service controls,
`plugins.experimental_callService` and `bb plugin call`. For example:

```sh
bb plugin call keep-awake/configuration getConfiguration
bb plugin call keep-awake/configuration setConfiguration --input '{"enabled":false,"selection":{"mode":"all"}}'
```

For a selection use `{"mode":"selected","hostIds":["host_1"]}`. The
shipping settings screen and `bb keep-awake` remain on the preview; this
machine proof does not switch defaults or replace those controls.
