# Service coverage, not preview adoption

BB-212 · R9. Use this alongside [V1 parity](../plugin-sdk-parity.md)
and the [extraction matrix](roadmap.md#extraction-matrix). The three
questions differ: can a plugin use a behavior, does bb use the same
binding, and can another implementation safely take over?

```sh
pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk
pnpm --silent plugin-sdk:parity --services > services.json
jq '.summary, .issues, .mixed' services.json
jq '.paths[] | select(.status == "open" and .kind == "review")' services.json
pnpm --silent plugin-sdk:parity --services --prefix bb.sdk.threads
```

The [report](../../packages/plugin-sdk/scripts/service-coverage.mjs)
assigns every V1 method and leaf property to a proposed service, a
scoped runtime binding, or a policy question. These are destinations,
**not grants**. A whole-service grant does not include admin controls,
private dispatch or an unrestricted SDK object. Keep V1 available
until the replacement and compatibility policy have been reviewed.

## Current review snapshot

The [five-pilot matrix](pilot-matrix.md) lists required and optional
contracts by entry, installed control comparisons, caller routing and
remaining extraction work. R9 has **260 implemented, 41 partial and
90 open**. Each partial row now has a specific limitation. Each open
row has a review proposal. Neither is a waiver.

```sh
jq '.paths[] | select(.limitation) | {name,target,limitation,test}' services.json
jq '.paths[] | select(.routing != "not-proven") | {name,routing,test}' services.json
```

Counts below are historical checkpoints, not additional paths.
The regression budget fails on a new name without evidence or an exact
review and on unreviewed changes to a mixed entry's capabilities.

## Baseline after R8

Starting from [1b83ede139](https://github.com/get-bb/bb/commit/1b83ede139b3660467e0b2de8af2c1c2c91a7d21)
and adding the installed KV deletion assertion, SDK .331 has 391 runtime
paths: 289 service, 36 binding, 66 review. **13 implemented, 14 partial,
364 open.** This deliberately counts less than the 283 available paths
in the earlier Context preview. These are paths, not a percentage of
the product or a release decision.

- `implemented` links a test for the corresponding behavior on the new
  generation. `partial` is narrower: e.g. selected host fields, only the
  dispatch decision, or typed provision instead of arbitrary wire names.
  The [budget check](../../packages/plugin-sdk/scripts/regression/budgets.mjs)
  checks file existence, **not** that assertions prove equivalence.
- `open` is the default even for another method on a proven service.
  New names match only on dot boundaries; the narrowest family wins.
  A new root needs a destination. No automatic proof by prefix.
- `review` rows are **not approved exclusions**. Separate user-only
  installation, recovery and administration from plugin operations.
  For setup, use settings and plugin UI; keep V1 configuration reporting.
  For invalidation, choose state keys; do not grant a global flush.
- `routing` is independent. Four AI controls have tested product paths;
  two hook paths have dispatch-only evidence. `not-proven` includes
  plugin-only infrastructure with no core replacement claim. Never
  infer extraction from an injected client or an installed entry.

### Proposed review boundaries

Use `.summary.proposedReviews` to split unresolved policy questions,
and `.paths[] | select(.review) | {key, preview, review}` to see the
specific recommendation, reason and reference. These references are
**context for review**, not evidence of a replacement. Each path remains
`open`, with `test: null` and no routing credit. A proposal does not
approve an exception, change the loader or remove an old grant.

After the interaction form proof the 391 paths comprise 288 service
destinations, 36 scoped bindings and **67 review questions**. The initial
inventory used `hosts.getEnrollmentCommand` instead of the SDK's actual
`hosts.experimental_getEnrollmentCommand`, so that operation had been
assigned to the general Hosts service. The [old preview](../../packages/plugin-sdk/src/testing/__tests__/next-resources.test.ts)
keeps `ctx.hosts.enrollmentCommand`. A [new installed Hosts reader](../../apps/server/test/services/plugins/plugin-safe-mode-route.test.ts)
gets neither enrollment nor Connect or environment management; a safe
mode cycle does not resurrect a retained client.

| Proposal     | Paths | Question before R11                                                                                                                                              |
| ------------ | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kernel`     |    20 | Keep identity, sign-in, migration and recovery usable even if the graph cannot start. Does any consumer need a separate public view?                             |
| `operator`   |    17 | Which controls, including enrollment and plugin installation, must remain explicit operator actions?                                                             |
| `projection` |    11 | Would filtered catalog and job summaries suffice without disclosing installation details or management authority?                                                |
| `scoped`     |    13 | Who owns cross-installation settings, machine environment management, experiment reloads and Connect shares? Can they be separated from unrelated product reads? |
| `legacy`     |     3 | Preserve binary callers. Review migration to validated settings, owned refresh and scoped enrollment rather than restoring status, global flush or join codes.   |
| `internal`   |     3 | Keep private telemetry and tunnel metadata out of the general author API. Which trusted adapters still need them?                                                |

The [review ledger](../../packages/plugin-sdk/scripts/service-reviews.mjs)
is checked by the existing coverage budget. New methods in a review
family require exact classification, not an inherited decision. A
missing reference, changed preview availability, duplicate or stale
entry fails the check. When implementing a reviewed path, remove its
proposal and add an explicit proof, or explain why the policy changed.
The ledger is not an authorization mechanism.

### After the baseline

The [CLI binding](../../packages/plugin/src/cli.ts) adds one implemented
path (14 implemented, 14 partial, 363 open). The [installed test](../../tests/integration/fake/keep-awake-services.test.ts)
compares help, malformed selections and JSON output before and after a
Keep Awake upgrade. The CLI writes to the same configuration read by
the service and vice versa. This is not a new CLI command or a claim
that bb's command dispatcher is replaceable.

[SettingsView.section](../../apps/app/src/lib/builtin-views.tsx) adds one
partial path (14 implemented, 15 partial, 362 open). Installed apps can
contribute components to their own plugin configuration page. This does
not cover V1's optional heading, description or mobile placement. The
[installed app tests](../../apps/app/src/lib/installed-service-apps.test.tsx)
check contributor identity, failure isolation and teardown.

[ThreadView](../../packages/plugin/src/thread-view.ts) adds three partial
paths after the agent bindings (19 implemented, 37 partial, 335 open).
A thread composer banner does not grant draft editing or menu commands.
A directive gets thread ID, source and attributes but no workspace file
opener. A thread action tab is not a fixed tab or a navigation panel.
The [installed app tests](../../apps/app/src/lib/installed-service-apps.test.tsx)
mount all three with the contributor's services, check scoped navigation
against host doubles, and verify that a failed upgrade cannot remove the
previous slots or publish a partial set.

The first Concurrency Limit pilot added partial `bb.background.service`
coverage (14 implemented, 16 partial, 361 open). Its effect started on
commit and was cancelled on withdrawal but did not register a job with
the supervisor. The dispatch and recheck rows cover only message dispatch.

[Threads 1.1](../../packages/plugin/src/threads.ts) adds queue deletion
and three partial paths (15 implemented, 19 partial, 357 open). Retry
requires a request ID and projects a receipt. Workspace and per-thread
queue reads return only retries. Send-now uses auto mode. The
[installed reader](../../apps/server/test/threads/turn-failed-retry.test.ts)
handles a real failure notification without receiving the full event,
cancels retries and inline messages, and sends a retry once. This wraps
the current product paths; bb itself still uses the underlying queue.

Threads 1.2 adds two partial reads (15 implemented, 21 partial,
355 open). `lifecycle(id)` returns execution status and archive and
deletion timestamps. `latestRequest(id)` projects only request identity
and retry ancestry. Neither replaces a full thread or a paged event log.

[Background](../../packages/plugin/src/background.ts) now binds both
named services and cron to the existing host supervisor (17 implemented,
20 partial, 354 open). The [installed tests](../../apps/server/test/services/plugins/plugin-background.test.ts)
exercise crash recovery, cancellation, setup failure, rejected drafts,
durable schedules and slow or unresponsive predecessors. The two machine
pilots retain the preview job names and running states. This is a local
binding, not a replaceable scheduler or a service control plane.

[Storage.sqlite](../../apps/server/src/services/plugins/service-sqlite.ts)
covers the ordered migration behavior and part of the database surface
(18 implemented, 21 partial, 352 open). The host keeps the connection;
the local interface is limited to prepared reads, writes and synchronous
transactions. It does not offer raw connection control, native extensions
or storage directories. [Workflows](../../tests/integration/fake/workflow-handoff.test.ts)
retains claims and cancellations across a preview and service round trip.

[Workspace reads](../../apps/server/src/services/plugins/builtin-workspace.ts)
add four partial paths (18 implemented, 25 partial, 348 open). Threads
1.3 projects the environment and provider from the existing thread row;
the full thread read is still partial. [Workflows source validation](../../tests/integration/fake/workflow-inputs.test.ts)
uses environment location, a rooted working file, available providers and
selected models. It does not need every environment or catalog field,
revision reads, or a general provider configuration API. These wrappers
call the installed caller's SDK. No core caller routing credit is implied.

[Installed child threads](../../tests/integration/fake/thread-children.test.ts)
add output and seven partial paths (19 implemented, 32 partial, 340 open).
Defaults omit source and tier. Listing and metadata are bound to the caller.
Creation is limited to hidden, lifecycle-owned children reusing an environment.
Sending covers a single text item; stop and archive omit the full receipts.
The five settled outcomes use the existing event gate, not a second retry
decision or a replay on restart. The fixture uses a scripted provider, two
installed callers and invalid requests. It does not run a workflow.

## Dependencies and lifetime

| Consumer                                | Required behavior                                                                        | Remaining boundary                                                                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| bb AI controls, jobs and plugin readers | One AiServices selection; many model contributions                                       | [Route and rollback audit](ai-callers.md); the contribution registry is not the selected provider                                                      |
| Concurrency Limit                       | Threads dispatch, running set and queue recheck; Hosts and per-machine capacity; storage | [Installed pilot](../../tests/integration/fake/concurrency-services.test.ts) compares queued turns, CLI, worker capacity and rollback; no stock switch |
| Keep Awake                              | Hosts, StorageKv and a selected machine worker                                           | [Worker exercise](../../tests/integration/fake/keep-awake-services.test.ts); keep UI observation separate from the worker lease                        |
| Task Dependencies                       | Tasks reads and changes, private edge storage, two TasksView outlets                     | [Independent build](../../examples/service-plugins/task-dependencies/README.md); the pilot wraps the existing store and page. No stock adoption credit |
| Provider Retry                          | Turn failure, availability contributors, retry command, scoped diagnostics               | A successful retry must be queued before recording a decision. No fallback command                                                                     |
| Workflows                               | Source validation, claim recovery, optional decision reader and thread state             | Distinguish no provider, no matching decision, a final decline and a queued retry. Stop the optional child, not the workflow                           |

An app can unmount while its server remains installed. A disconnected
machine stops accepting operations without withdrawing the server.
Track each entry independently. A browser must never acquire a host
grant through a slot. An old callback must not regain authority on a
new generation.

**Cycle before extraction.** [Thread placement](../../apps/server/src/services/threads/thread-environment-placement.ts)
calls environment creation and the environment engine. In reverse,
[creation](../../apps/server/src/services/environments/environment-creation.ts)
uses thread placement and the [engine](../../apps/server/src/services/environments/environment-engine.ts)
checks live threads, owner provisioning and cleanup. Do not translate
both imports into required graph edges. Before moving either provider,
separate the usage decision from placement: distinguish free, in use
and unknown; refuse destructive cleanup on missing, retired or failed
authority. Revalidate at commit and test recovery and the separate
machine-removal path. This is an audit, not a change to cleanup policy.

### Provider Retry → Workflows

Both private pilots import
[`RetryDecisions`](../../packages/plugin-pilots/retry/api.ts) from
`@bb/plugin-pilots/retry-api`. The contract is `provider-retry/decisions`
version 1. It exports a read by thread ID, not a queue command, plugin
lookup or a raw diagnostic. The selected provider need not have the
package name of the original plugin.

[Provider Retry](../../packages/plugin-pilots/retry/provider.ts) shares
the read used by the CLI and the original `decision.get` caller. Only
the request ID and decision kind and reason reach the new reader.
[Workflows](../../packages/plugin-pilots/retry/workflows.ts) follows
the optional binding. Absence, a pending decision (`null`) and a failed
read are different. A refused, malformed, timed-out or retired read
fails that attempt. It does not trigger discovery or another call.
The existing workflow policy still checks the queue and latest turn
before deciding whether a worker needs another attempt.

- [Native graph test](../../packages/plugin-pilots/test/retry.test.ts):
  hold the retry command, verify the decision is absent until commit,
  withdraw the provider with a retry already queued, refuse a later
  command and replace a reader mid-call.
- [Worker comparison](../../packages/plugin-pilots/test/workflows.test.ts):
  start the real workflow service against a disposable database and
  simulated provider. Bind the optional provider **after** the child
  starts. On a final decline both paths fail the run with the same
  error and one child. Only the preview uses historical discovery.

Those two tests use paired registration surfaces in a harness. The
[service server](../../packages/plugin-pilots/retry/server.ts) now also
runs Provider Retry without the preview. An [installed comparison](../../tests/integration/fake/retry-services.test.ts)
checks real scheduling, live settings, CLI and saved decisions across
both generations and rollback. [Native routing tests](../../packages/plugin-pilots/test/retry-service.test.ts)
cover contributor order, validation, timeout, retirement and refusal.

The [installed Workflows handoff](../../tests/integration/fake/workflow-handoff.test.ts)
now exercises the same decision and wait loop as the real worker against
a disposable server. A provider withdrawal must not restart the reader or
erase queued work. A different offer stays inactive until chosen. A
refused read fails that check; the worker can reassess after withdrawal.
Re-selecting the original brings its saved decline back without another
command.

[The installed worker](../../tests/integration/fake/workflow-worker.test.ts)
also executes the shared QuickJS engine and command handlers on both
generations. A failed scripted child waits through a refusal and reads the
real Provider Retry decision after selection changes. Its ID stays the
same; the queue stays empty. The comparison checks nested file lookup,
cached and live calls, live limits, notifications, interrupted-run recovery,
one successful stop and history after rollback. [The attempt lifetime
test](../../apps/server/test/services/plugins/plugin-background.test.ts)
checks synchronous checkpoint and stop before withdrawal, no cancellation
on refusal and no access after withdrawal.

The [tool comparison](../../tests/integration/fake/workflow-worker.test.ts)
uses the installed skill tree, the actual agent configuration resolver and
the same two tools on each generation. The origin gets the run tool and
skill. A live worker gets only the result tool with its schema. A wrong
value is repairable; one corrected value completes the same call. The
terminal worker has no tools. Old handles fail after both switches.

[Agents](../../packages/plugin/src/agents.ts) adds two partial paths
(19 implemented, 34 partial, 338 open). Only Standard Schema tools with
exportable input schemas are supported, not arbitrary V1 parameter
objects. The selector receives thread, project and origin IDs, not
metadata, provider details or the full session. [Installed server
tests](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
cover cancellation, scope, bad results, duplicates, deadlines and
rollback. No tool sources, MCP servers or separate instruction providers
are covered by these two paths.

[WorkflowRuns](../../packages/plugin-pilots/retry/runs.ts) shares
the existing run view and stop policy with the preview. The installed
comparison uses the app binding, not a user grant. Active, latest and
specific views agree across upgrade and rollback. A stop sends both
`active/<threadId>` and `view/<threadId>` invalidations. A mismatched
thread, malformed call or retired binding cannot stop a run. The tests
build and serve both app generations and exercise the live transport.

The [browser comparison](../../packages/plugin-pilots/README.md#installed-workflows-ui)
used those entries in one open thread with the scripted provider. The
preview card, banner and restored panel followed an interrupted run to
its new child. With two runs, stopping the first left the second active.
Stopping the second offline from the CLI updated the open app on
reconnect. Rollback kept both terminal cards and the selected tab.

The [routing comparison](../../tests/integration/fake/account-routing.test.ts)
runs the historical Account Pool registration and its typed replacement
against the same route policy and scripted hub. Threads 1.5 checks the
latest request before returning a model, not the full event. This is
still partial coverage of event history; it adds no new row. See the
[optional contribution](../../packages/plugin-pilots/README.md#account-pool-routing).

Stock Account Pool still publishes its historical availability method,
not the typed routing hook. No stock switch, public contract release or
conversion credit is implied.

### Skill management

The [server bindings](../../apps/server/src/services/plugins/builtin-skills.ts)
cover five installed skill operations and six registry operations (30
implemented, 37 partial, 324 open). They do not add a preview wrapper or
grant app access. The [comparison](../../tests/integration/fake/skills.test.ts)
installs a V1 and a service client against a disposable project. It checks
the same typed skill listing, files, revisions, HTTP 409 on stale writes,
withdrawal and deletion. Both provide `providers`. Only V1 keeps the
older, undeclared singular `provider` field on raw list entries. The [registry checks](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
exercise an installed service caller against a controlled SDK double:
arguments and results, cancellation and a refused install with no retry.
They do not contact an upstream catalog or install an external package.
Neither set of checks demonstrates that the host uses a replaceable
skills backend.

### Terminal sessions

The [terminal binding](../../apps/server/src/services/plugins/builtin-terminals.ts)
adds nine server paths (39 implemented, 37 partial, 315 open).
The [installed reader](../../apps/server/test/public/public-terminals.test.ts)
uses a disposable server and a fake daemon. It compares the three list
scopes and reads with the existing SDK, counts input and resize messages,
checks replay filtering, and verifies that a dirty session stays open
until explicitly restarted or force-closed. The replacement must open
before closing the old session. No shell is started. This is not an app
projection, core routing or process replacement proof.

### Thread interactions

The [server sources](../../apps/server/src/services/plugins/builtin-interactions.ts)
bind five interaction operations and one form request separately
(45 implemented, 37 partial, 309 open). Two [installed comparisons](../../apps/server/test/public/public-thread-interactions.test.ts)
exercise a scripted queue and the real form lifecycle. A wrong thread,
unavailable decision and conflicting answer are refused. A repeated
matching answer queues one command. A plugin form can be cancelled
across generations in either direction. Request abort, child detachment,
timeout and plugin disposal leave no pending form; only submission runs
the description callback. This is server behavior, not proof of an app
renderer or a replacement interaction backend.

### Interaction forms in the app

The [app registration](../../apps/app/src/lib/builtin-views.tsx)
binds `app.slots.pendingInteraction` to `InteractionView.form`
(46 implemented, 37 partial, 308 open). The [installed app test](../../apps/app/src/lib/installed-service-apps.test.tsx)
covers owner checks, shortcut cleanup, failed replacement and stale
submissions; the [composer test](../../apps/app/src/components/plugin/PluginPendingInteractionComposer.test.tsx)
compares the normal composer with the compact parent card. The latter
uses a provider request: cancel stops the turn rather than calling the
plugin-form cancellation route.

For a manual check, pair the [form examples](../../packages/plugin/README.md#render-a-form-in-the-app)
in a disposable plugin, add two more choices and register choice and
submit shortcuts. Start the server request from a test CLI handler on a
scripted thread. In one production-app tab, selecting Documentation and
submitting offline showed `Failed to fetch`. Reconnecting kept the same
pending ID and selection until explicit submission. The handler received
one answer and the saved label appeared in the timeline. A second form
returned user cancellation. Disabling the plugin with a third form open
aborted the invocation and left no pending form. Re-enabling it accepted
a new answer via the configured keyboard shortcuts. This is not a new
CLI command, a general decision grant or a custom timeline renderer.

### Fresh installation

The [installer](../../apps/server/src/services/plugins/plugin-registration.ts)
captures the fresh generation's `plugin/install` listeners while it still
holds the lifecycle lock. The existing handler runner dispatches after
CLI synchronization. The [installed test](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
pauses that synchronization and reloads the plugin: the new generation
must not receive the old event. It also checks serial callbacks, failure,
withdrawal, a rejected draft, missing dependencies, restart, removal and
reinstallation. This is one scoped binding (47 implemented, 37 partial,
307 open). The 67 pending policy questions are unchanged.

### Host files

Eight V1 paths use three explicit, host-addressed grants. The [paired
installation](../../tests/integration/fake/files.test.ts) exercises an actual
temporary checkout: a Git revision different from disk, directory and
file queries, guarded and binary writes, two live preview leases, move
and removal. The daemon acknowledges tree edits with `ok`, but the server
also returns `progress`. The service validates the public operation
response, not a daemon response that would reject an already completed
edit. The [grant tests](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
keep the existing rooted `Files.read` narrow and check a failed write
is attempted only once. 55 implemented, 36 partial, 300 open. These are
wrappers, not routed bb callers.

### Projects and checkouts

The [two-machine test](../../tests/integration/fake/projects.test.ts)
compares installed project and source calls against V1. Checkouts have
one default across machines, but their additional folders are independent.
A [scripted clone](../../apps/server/test/public/public-project-clone-sources.test.ts)
checks one queued command per explicit attempt, refusal without an extra
source and success on a new request. No remote repository is contacted.
Project readers get metadata, not thread snapshots: V1 `include: "threads"`
still needs a projection. Project list stays partial. No machine environment
service or core caller routing is implied. 67 implemented, 37 partial,
287 open.

### Project workspace

Ten more paths have [installed comparisons](../../tests/integration/fake/project-workspace.test.ts).
The project file service checks environment ownership before reading:
the V1 file content client uses an environment-only URL when given an
environment ID. The new contract rejects conflicting project and
environment IDs rather than ignoring one of them. The test also covers
default and explicit hosts, extra folders, Git branches, a shared skill,
provider refusal, inherited defaults and binary attachments copied in
both directions. Uploads take bytes, not a browser `File`. 77 implemented,
37 partial and 277 open. The workspace grant does not expose project
edits, attachment commands or a product caller route.

### Prompt history and sections

[Installed callers](../../apps/server/test/public/public-prompt-history-list.test.ts)
compare project, thread and workspace history with the existing SDK.
The queue is visible in recent thread prompts, not workspace pages.
One stored attachment keeps its project ID, mentions keep their ranges,
and the paging grant works after the recent reader is disabled. Section
name conflicts, rename and deletion are checked against a real assigned
thread. Seven paths, no product routing change. 84 implemented, 37 partial,
270 open.

### Thread relationships and attribution

[ThreadTree](../../apps/server/test/public/public-thread-cascade.test.ts)
compares ancestor, descendant and cascade results to V1. A lifecycle
dependent can be affected without being a child. The read-only grant
cannot perform an archive or delete. [ThreadMetadata](../../apps/server/test/public/public-thread-plugin-metadata.test.ts)
tests distinct installed namespaces, exact patch counts, failed merged
updates and batch reads after soft deletion. All three metadata paths
remain partial: V1 permits an explicit other plugin ID. Keep those
callers on V1; review typed owner contracts instead of widening a
caller-owned namespace. 88 implemented, 39 partial, 264 open.

### Queued messages

The [installed queue test](../../apps/server/test/threads/queued-message-update.test.ts)
compares both read scopes, positive and negative wait-holder filters,
ordering, stale edits and group conflicts. Two grouped rows produce one
scripted start. A steer during startup returns the same pending row, not
a second turn. A scheduled edit keeps its lease through a time change;
both APIs can release it. The pilot's retry-only projections are unchanged.
Ten paths now use the complete queue adapters (one previously implemented,
two partial and seven open). 97 implemented, 37 partial, 257 open.

### Thread directory, search and markers

[Three installed callers](../../apps/server/test/public/public-thread-directory.test.ts)
compare list filters, grouped counts, running capacity, mentions, search
groups, full and compact sidebars and pin order against V1. A hidden active
thread occupies capacity without appearing in default counts or search.
Expanded project lists belong to the directory, not to the metadata-only
Projects grant. Search can return message text; directory access alone
does not allow that. Marking and pinning return snapshots and reordered
rows without giving callers a general list operation. Thread detail still
lacks optional host and environment expansions. 110 implemented, 34 partial,
247 open. The dispatch pilot and stock sidebar are unchanged.

### Thread changes and runtime controls

[Installed edits, archive and deletion](../../apps/server/test/public/public-thread-cascade.test.ts)
keep explicit confirmation separate from cascade reads. The archive aliases
both refer to one operation. Restoring a dependent before its owner fails.
[Controls](../../apps/server/test/public/public-thread-banner-actions.test.ts)
preserve a refused plan, return the status after an explicit stop and use
the persisted goal event rather than the stale provider reply. One
[compact request](../../apps/server/test/public/public-thread-compaction.test.ts)
starts one scripted turn and reports progress, not completion. The worker's
narrow stop and archive helpers remain unchanged. 120 implemented, 32 partial,
239 open. No product caller has moved onto these grants.

### Pane signals, saved tabs and thread storage

[Installed navigation and tabs](../../apps/server/test/public/public-thread-tabs.test.ts)
match V1 on connected-client delivery and all twelve stored tab kinds. A
broadcast to no clients succeeds with zero deliveries. Opening a pane does
not change tab state. A stale tab replacement returns 409 without another
change notification. [Installed storage reads](../../apps/server/test/public/public-thread-data.test.ts)
compare the server-selected root, file and directory matches and truncation
during provisioning. The daemon is scripted; no app render or host file
access is inferred. 127 implemented, 32 partial, 232 open.

### Work links, restoration and background tasks

[Installed environment callers](../../apps/server/test/threads/thread-environment-restore.test.ts)
compare held, missing and run-environment refusals, made versus attached
origin, shared links, repeat changes and withdrawal. Restoration is a
separate grant. The starting snapshot names the old workspace; one provider
restore replaces it and reaches idle without creating a turn.
[Background items](../../apps/server/test/public/public-thread-background-tasks.test.ts)
use a scripted daemon. Only the stoppable running item sends a command.
These services use current server behavior; they do not extract environment
ownership or replace the thread usage check. 133 implemented, 32 partial,
226 open.

### Turn delivery and history edits

[Execution and retry](../../apps/server/test/threads/turn-failed-retry.test.ts)
retain execution source, queued reason, failed request and attempt, plus
caller attribution on scheduled input. A
[lost reply after sending](../../apps/server/test/public/public-thread-send-idempotency.test.ts)
leaves one submitted turn and no duplicate queue entry.
[Rewrites](../../apps/server/test/threads/thread-edit-message.test.ts) have
a separate grant: V1 reads the committed operation result without another
rewrite; changing the replacement conflicts. The narrower worker methods
remain available. 137 implemented, 29 partial, 225 open.

### Creating and forking

[Installed creation tests](../../apps/server/test/public/public-thread-fork.test.ts)
verify scheduled work, hidden forks, owner metadata, a second checkout and
cross-machine refusal before provisioning. Legacy callers can still specify
a non-plugin origin. ThreadCreation cannot: it always uses the current
plugin ID. It also separates ordinary spawn from fork instead of exposing
the delegated `startedOnBehalfOf` path. Keep **both** rows partial until
those differences are reviewed. Worker child creation remains unchanged.
137 implemented, 30 partial, 224 open.

### Event history, waits and visible messages

[Installed reads](../../apps/server/test/public/public-thread-status-wait.test.ts)
compare filtered event pages and role-specific conversation previews with
V1. Context usage, cursor exclusion, null on an expired event query and
rejection on a timed out condition are independent assertions. Aborting
the client previously left a live server waiter until a change or deadline.
Both long polls now detach on disconnect, including plugin withdrawal.
[Retry evidence](../../apps/server/test/threads/turn-failed-retry.test.ts)
distinguishes a terminal error from a scheduled retry.
[Message neighborhoods](../../apps/server/test/public/public-thread-messages.test.ts)
follow visible sequence order across steering and exclude agent-only context.
A message reader cannot issue raw event queries. The existing narrower
request and model projections are unchanged. 143 implemented, 29 partial,
219 open.

### Thread timeline and current state

[Installed scrollback](../../apps/server/test/public/public-thread-timeline-scrollback.test.ts)
compares recent and older windows with V1 and hydrates a collapsed turn
from its recorded range. Applying a retained delta yields the same page
as a fresh legacy read; an unknown tag returns the full window. A separate
head reader sees usage updates after the timeline reader is disabled.
No change to the product renderer or push protocol. 146 implemented,
29 partial, 216 open.

### Title generation and whole-thread files

[Title tests](../../apps/server/test/threads/thread-title-regeneration.test.ts)
exercise a separate command through the selected AI provider, not a general
prompt or edit grant. Hidden input stays out of the prompt. Failure and
explicit opt-out retain the previous title.

[Backup recovery](../../apps/server/test/threads/thread-files.test.ts)
preserves every event and another plugin's metadata through V1 export,
purge and import. The new metadata client cannot read that namespace.
Adding backup and restore to that client would break the boundary. Both
operations remain open for review as possible operator actions, not
approved exclusions. The earlier preview and V1 still have both methods.

The updated split is 286 service destinations, 36 scoped bindings and
69 review questions (19 operator, all other categories unchanged).
147 implemented, 29 partial, 215 open.

### Environment, host and expanded thread reads

[Three installed readers](../../apps/server/test/public/public-thread-directory.test.ts)
compare host details and lists, environment filters and optional thread
expansions with V1. The tests distinguish missing workspaces, held and
destroyed workspaces, and removed machines whose names remain in history.
The existing pilot roster and environment location contracts stay narrow.
No enrollment, teardown or machine-management grant is needed for these
reads. 152 implemented, 26 partial, 213 open.

### Environment workspace operations

[Search and metadata](../../apps/server/test/public/public-environment-repos.test.ts)
preserve folder provenance, deduplicate Git roots and reject reads during
provisioning. Only changed metadata emits a change notification. The separate
[commit command](../../apps/server/test/ai/commit-message.test.ts) reads
the installed Git plugin and uses a simulated machine and commit-message provider.
An accepted commit followed by a lost response sends no second request.
156 implemented, 26 partial, 209 open. These checks do not replace the
environment engine or its lifecycle rules.

### Environment provisioning and removal

[Installed callers](../../apps/server/test/environments/environment-holds.test.ts)
observe unknown availability before the probe completes, then match V1.
Provider setup works with no thread, with or without waiting. Disabling
the creator releases only the plugin hold. After exhausted retries, a
busy machine refuses recovery; a clear check removes the resource once.
[Archive and removal](../../apps/server/test/public/public-environments.test.ts)
are separate. A hidden child in another workspace follows its parent,
an unrelated thread stays active, and a destroyed row can still have an
in-progress receipt. 161 implemented, 26 partial, 204 open. This wraps
the existing engine; it does not move the thread usage checks.

### Host folders and labels

[Two scripted machines](../../apps/server/test/public/public-host-discovered-repos.test.ts)
exercise separate browsing, native folder choice and label updates.
A mismatched picker request, excessive path list and aborted read send
no command. Cancelled and accepted choices each send one. Disabling the
picker leaves browsing intact. Updating labels cannot change permissions
or the other machine. 167 implemented, 26 partial, 198 open.

### Provider tool jobs

[Installed readers](../../apps/server/test/public/public-provider-installations.test.ts)
and V1 see the same job on the target machine. Duplicate starts while
running cause one simulated installation. Another host returns 404.
Withdrawing a reader does not stop the job. The private SDK
[wait loop](../../packages/sdk/test/job-wait.test.ts) retries transient
reads, not observer exceptions. Previously a callback's TypeError could
be mistaken for a network fault and even disappear on a terminal result.
There is no real software install in this proof. 173 implemented, 26
partial, 192 open.

### Machine lifecycle

[One simulated launch](../../apps/server/test/services/machines/provider-orchestration.test.ts)
serves V1 and service requests with the same key. Withdrawing a wait does
not remove the machine. A held resume reports the durable intermediate
phase. The server machine cannot be suspended or removed. Normal removal
cannot select [forced recovery](../../apps/server/test/services/machines/force-removal.test.ts)
by passing an extra flag. Only the independent grant can finish the
stranded teardown. A [protocol retry](../../apps/server/test/public/public-host-management.test.ts)
queues only for an older daemon. Reconnection prepares new enrollment
commands, so it remains open for operator review alongside enrollment,
not an approved exclusion. 181 implemented, 26 partial, 184 open; 285
service paths, 36 bindings and 70 review proposals.

### Full provider directory and model picker

[Two scripted machines](../../apps/server/test/system/provider-routing.test.ts)
verify primary, host, environment and project lookups. The same picker
covers both V1 model queries and system execution options. It retains
the target permission ceiling, selected-only models and structured
errors. The narrow [workflow inputs](../../tests/integration/fake/workflow-inputs.test.ts)
remain unchanged. The [installed catalog test](../../apps/server/test/system/provider-management.test.ts)
shows that enabling a provider can reactivate a disabled plugin while
leaving a sibling off. Keep that command open for operator review, not
part of catalog reads. 185 implemented, 24 partial, 182 open including
71 review proposals.

### Workspace appearance and layout

[Theme and guide tests](../../apps/server/test/system/appearance.test.ts)
cover chapter aliases, custom palette preview, explicit and retained
favicon colors and fallback when the file disappears. The first
implementation let a write outlive a cancelled favicon lookup. The
service now checks the active caller again before writing. Installed
[preference clients](../../apps/server/test/public/public-ui-preferences.test.ts)
match V1 across all keys. Conflicting edits fail in both directions.
Legacy provider aliases, deduplication, keyed maps, empty lists and
nullable defaults keep their meanings. 193 implemented, 24 partial,
174 open.

### Workspace activity and release information

[Installed readers](../../apps/server/test/public/public-thread-directory.test.ts)
distinguish absent threads from empty child lists, read an active plan,
and match V1 attention and desktop quit prompts. The legacy status
lookup summarizes a project and a thread independently. It is not a
health service and does not introduce `ctx.status`.
[Release tests](../../apps/server/test/app/mobile-app-releases.test.ts)
use scripted version and mobile metadata. Concurrent V1 and service
requests share one manifest and asset lookup. Missing, invalid and
mismatched metadata return no Android details. No update permission,
installer download or product routing change. 199 implemented, 24
partial, 168 open.

### Platform maintenance

A [scripted launcher](../../apps/server/test/public/public-system-app-update.test.ts)
exercises separate reads, acknowledgment, scheduling and immediate
application. Scheduling twice while a thread is active requests one
deferred update. An invalid confirmation cannot start it. A refusal
stays a 409. A lost reply after the simulated restart does not trigger a
second apply. These are administrative grants, not release approval.
The [command test](../../apps/server/test/public/public-system-cli-command.test.ts)
uses a recording launcher; no executable or PATH changed. [Two simulated
machines](../../apps/server/test/system/install-cli-skills.test.ts)
receive one install each and retain distinct success and failure results.
An unknown machine prevents the batch before dispatch. No real updates
or skill installations. 210 implemented, 24 partial, 157 open.

### Scoped system reads, overrides and infrastructure

[Provider readiness](../../apps/server/test/system/provider-states.test.ts)
preserves environment routing and paused-machine behavior.
[Usage](../../apps/server/test/public/public-system-usage-limits.test.ts)
shares the V1 cache and refresh behavior. Both remain **partial**:
account and setup fields and raw quota errors are not part of these
contracts. [Keyboard tests](../../apps/server/test/system/app-keybindings.test.ts)
cover platform overrides, null bindings, duplicates, inactive plugin
commands and V1 reset. The layout is only a **partial** projection of
system config; replacing keyboard overrides does not replace settings.

[Two installed owners](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
create separate file directories after commit. Contents survive a
reload; the original accessor stops working. Loopback fails until bind,
and the app URL tracks changes. These checks cover **service calls**,
not sandboxing Node file operations. Account Pool, MCP and Storage
Retention still reference the wider data root. Review their needs
individually rather than declaring the owned directory equivalent.

The server root, managed config reload, experimental feature changes
and full settings replacement remain open for review. The last two can
affect active plugins, routing or user consent. See the exact
[proposals and references](../../packages/plugin-sdk/scripts/service-reviews.mjs).
214 implemented, 27 partial, 150 open including 75 proposals. No routing
change.

### Worker-local bindings and typed progress

[Worker tests](../../packages/plugin/test/host.test.ts) exercise
explicit path grants, cancellation during watch registration,
post-call delivery, teardown, invalid signals and stale emitters.
[Server tests](../../apps/server/test/services/plugins/machine-service-source.test.ts)
reject malformed imports and event payloads and detach retired
subscriptions. The machine manifest and invocation signature include
the worker-local import. It adds no edge to the server graph.

[Two daemons](../../tests/integration/fake/machine-services.test.ts)
retain different persistent markers. Restart and reconnect preserve the
owner's marker and allocate fresh scratch space. Switching the provider
does not transfer that marker. A scripted watcher on one daemon drives
a real worker notification after its call completes; the receiving
server sees the machine ID separately from the validated payload.
Switching providers closes the watch once and does not replay progress.
ABI 1 and the daemon protocol are unchanged. 218 implemented, 27
partial, 146 open.

### Server contributions and ownership review

[Installed mention providers](../../apps/server/test/services/plugins/plugin-mention-providers.test.ts)
compare the same provider and item IDs in two plugins, one using V1.
The composer search route returns matching rows, filters triggers and
keeps resolution separate. Disabling the contributor cancels an
outstanding search; its replacement answers once. This is not a
conversion of Docs.

[Installed models](../../apps/server/test/services/plugins/plugin-ai-services.test.ts)
use the same service ID in two plugins. Product title and voice calls
reach the selected fixture. A rejected draft keeps the first offer.
On replacement, the old registration is released before publication,
a pending title is cancelled, and the next call sees the new offer.
Disposal cannot remove a replacement. This exercises the existing
catalog path, not a second selection policy or an agent provider.

The [review ledger](../../packages/plugin-sdk/scripts/service-reviews.mjs)
now separates desktop listings, user-visible control and native profile
transfer. Connect and Tailscale server access and Modal's machine
resource lookup need owner-specific review. The installed directory
reader gets neither these older surfaces nor provisioning, forced
removal or registration. These 15 proposals remain open, not approved
exclusions. 220 implemented, 27 partial, 144 open (including 90 review
proposals). No additional routing claims.

### Server HTTP and diagnostics

[Installed wire checks](../../apps/server/test/services/plugins/plugin-wire.test.ts)
compare a native Fetch handler with V1 for an owner request, scoped
route and JSON command. Request identity comes from the dispatcher's
context, not a caller argument chosen by the plugin. Disconnect before
return cancels a late body. Withdrawal during streaming ends the reader
and cancels the source once. A real loopback socket continues through
a rejected draft, closes on a successful swap and cannot be used by the
withdrawn generation. HTTP and upgrade handlers can share a path.

[Log checks](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
compare the four severity levels, multiline message boundaries and
separate owner tails. A retired writer cannot append to a new instance's
log. 227 implemented, 23 partial and 141 open including 90 review
proposals. No new product routing evidence.

### State producers

[Installed V1 and service readers](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
exercise silent registration and abort on unwatch and disposal.
[Graph checks](../../apps/server/test/services/plugins/service-graph.test.ts)
share producer work by service, member and canonical input, not by ID
alone. Two panels with reordered fields start one job. A different page
starts a separate job. Withdrawal during a failed draft is not allowed;
replacement aborts the old producer. Invalid arguments never reach the
callback. The owner uses ordinary state refresh paths, not wire tags.

Only states with producers need arguments on the private watch stream.
[App tests](../../apps/app/src/lib/app-service-client.test.ts) check bounded
handoff before closing a prior stream, stale frame rejection and release.
[Installed apps](../../apps/app/src/lib/installed-service-apps.test.tsx)
recover reads with and without producers without retrying the command.
This preserves the producer lifetime, not all grouped invalidation
semantics. Git remains mixed. 228 implemented, 23 partial and 140 open
including 90 review proposals.

### Resource changes and declared occurrences

[Two installed callers](../../apps/server/test/services/plugins/plugin-sdk.test.ts)
use independent server SDK connections. Their detail events, thread
metadata and configuration changes agree. The new listener keeps the
resource grant and stops on explicit removal, cancellation or retirement.
The server connection event describes this SDK link, not browser
reachability. App streams must send `ready` before even a synchronous
`connecting` snapshot. A [listener that cancels during registration](../../apps/server/test/services/plugins/service-graph.test.ts)
still releases its subscription exactly once.

The publication comparison covers delivery to current consumers. The
owner emits a declared event, never a raw V1 channel; wrong members,
invalid values and a retired owner fail. A detached reader gets no
further updates. These are ephemeral events, not a durable cursor or
global invalidation. 230 implemented, 23 partial and 138 open including
90 review proposals. No change to product routing counts.

### Retention decisions

[The installed purge proof](../../apps/server/test/threads/thread-purge.test.ts)
places a V1 handler between two service listeners. After soft deletion
they see the same thread and project IDs in installation order. Any
wait, invalid decision, throw or timeout retains the rows, without
short-circuiting the rest of that pass. A late success cannot finish an
old sweep. Immediately before marking a purge started, core verifies
that the registrations which agreed are still live and no voter joined.
Replacing a listener while another one waits, even after the old one
answered, defers removal to a fresh sweep. Once removal starts a later
sweep cannot ask about the removed thread. A listener cannot delete a thread or schedule a sweep
through this grant.

The V1 recheck only wakes **dispatch**. [The installed dispatch proof](../../apps/server/test/threads/dispatch-hooks.test.ts)
exercises the queue recheck on the Threads service. Hook registration
remains partial: the capacity context does not include the full V1
dispatch input. This is dispatch routing evidence, not an alternative
implementation of thread deletion. 231 implemented, 22 partial and 138
open including 90 proposed reviews.

### Lifecycle snapshots

[Installed listeners](../../apps/server/test/services/plugins/plugin-thread-events.test.ts)
compare the complete records for ten thread transitions and three
workspace events with V1. A listener that mutates a snapshot and throws
cannot change another reader's copy, interrupt delivery or undo the
transition. [The creation gate](../../apps/server/test/services/plugins/plugin-thread-creation-event-order.test.ts)
holds a failure until the creating plugin has received its own spawn
or fork result, even when the reply is delayed.

[Queue and settled listeners](../../apps/server/test/services/plugins/plugin-thread-settled.test.ts)
compare each grouped and cancelled row and all five terminal outcomes.
The [failure proof](../../apps/server/test/threads/turn-failed-retry.test.ts)
compares the full error, acceptance and rate-limit details to the V1
event builder. Pending interactions preserve both provider questions
and plugin-owned form data without sharing an editable object. That
accounts for all 19 V1 lifecycle names. An exhaustive
[host map](../../apps/server/src/services/plugins/builtin-lifecycle.ts)
guards against new names being silently omitted. The old narrow queue
and retry projections stay intact.

`bb.events.on` counts once. 232 implemented, 21 partial and 138 open
including 90 proposed reviews. No new control methods or stock plugin
conversions.

### Input-aware dispatch decisions

[Installed policies](../../apps/server/test/threads/dispatch-hooks.test.ts)
receive either the existing capacity fields or a separate
`MessagePolicy` projection of the public V1 dispatch context. The
latter renames `experimental_submission` to `submission` and omits
legacy-only `startedOnBehalfOf`, singular `queuedMessage` and the
database-only project sort and deletion fields. The V1 object is
unchanged. Mutation of the new input cannot change a later vote.

Compared cold placement, a steer, a draft held through a paced
recheck, one eventual submit and grouped mixed authors. A policy
replaced before or after its vote while another handler is deciding
invalidates the attempt. No in-pass retry. This and [the purge
proof](../../apps/server/test/threads/thread-purge.test.ts) cover both
V1 decisions. Only the dispatch program is routed through the policy
checkpoint; this does not prove a replaceable Threads implementation.
233 implemented, 20 partial, 138 open including 90 review proposals.

### Session contributions

[Installed session tests](../../apps/server/test/services/plugins/plugin-agent-contributions.test.ts)
build the actual start and submit payloads and the separate server
configuration. V1 callbacks remain synchronous. Service hooks have a
five-second limit. The existing compact selector stays separate; a
full selector, a server list or a tool source gets only the metadata
of the declaring plugin. Instructions use IDs only. Covered conflicts,
own-route validation, omission, label order, truncation and retirement.

The same V1 and service source cases compare names, namespaces, invalid
entries, fallback markers and calls. A retained listing from a different
thread or a previous load cannot execute. The [agent bridge](../../packages/agent-runtime/src/thread-mcp-servers.test.ts)
checks whether to prefer a server over the corresponding tools. These
are fixture commands, not live agent sessions. The raw JSON escape hatch
for static tools remains partial: dynamic listings do not make it part
of `Agents.tool`. No conversion of MCP Gateway or other stock entries.
237 implemented, 19 partial and 135 open including 90 review proposals.

### Provider environment and readiness contributions

[Paired starts](../../apps/server/test/services/plugins/plugin-agent-contributions.test.ts)
compare the V1 and service contributions, first-wins conflicts, attribution
and default value omission. The [graph](../../apps/server/test/services/plugins/service-graph.test.ts)
requires a single provider ID even for untyped callers. No global listener
or cross-provider evaluation. A failed second registration rolls back;
a replacement has its own registration lifetime.

[Scripted readiness](../../apps/server/test/system/provider-states.test.ts)
uses a matching contribution for an expired result, not a ready result.
An unrelated owner, a different provider ID or withdrawal while health
is being resolved cannot supply that answer. 239 implemented, 19 partial,
133 open including 90 review proposals. These are synthetic settings and
responses, not a switch of the shipped Account Pool plugin.

### Machine-backed agent registration

[Provider registration checks](../../apps/server/test/services/plugins/plugin-provider-registration.test.ts)
use an inert host artifact, the real registry, picker listing and command
construction. A draft cannot reserve another plugin's provider ID or
replace the live entry on failure. Two dependent drafts claiming a new
ID together both roll back. Tested current settings, invalid derived
options, same-ID replacement, stale leases and disable. No bridge
process or real model was run.

`bb.providers.register` moves to partial. This covers host declarations
during activation; not server placement, late re-declaration, internal
setup UI or the V1 unavailable-listing path for a broken host artifact.
239 implemented, 20 partial, 132 open including 90 review proposals.

### In-process agent registration

[Server placement checks](../../apps/server/test/providers/server-placed-provider.test.ts)
exercise the same scripted echo implementation through V1 and
`ServerProviders.register`. Compared dynamic catalogs, session options,
streaming, a second turn, stop, unsolicited turns, questions and approval,
restart, clearing context, a tool call and refusal with no host or
environment. Also tested a single accepted steer during an active turn,
factory failure, draft withdrawal and a retired model result. No real
agent ran. Capturing the initial catalog method lost later model changes;
the service now resolves that optional method at read time.

Both placement grants use the same registry and ID claims. Only the
server grant accepts a bridge factory, and only the host grant accepts
machine settings. The packed server type surface derives from the same
protocol declarations with a Zod type peer, not a V1 runtime dependency.
The registration row stays partial for late re-declaration, private setup
UI and unavailable listings; no change to the totals or routing evidence.

### Environment registration and recheck

[Held setup](../../apps/server/test/environments/create-steps.test.ts)
compares the engine's version 2 control to an installed service, including
the path key, attach and setup order and claim release. Retained steps
are invalid after the operation. [Installed provider checks](../../apps/server/test/threads/environment-providers.test.ts)
cover checkout facts, Valibot defaults, refusal before allocating a thread,
live cache recheck, cancellation and removal by key. A [linked collision](../../apps/server/test/services/plugins/plugin-provider-registration.test.ts)
between a concrete provider and a composition must roll both drafts back.

Registration stays partial: activation only, not late re-declaration or
the older thread-bound provider API. Recheck uses the existing scheduler.
No machine bootstrap or change to usage checks. This is not extraction:
the Threads/Environments cycle is still open. **240 implemented, 21 partial,
130 open** including 90 review proposals.

### Machine registration and connection handoff

[Machine orchestration checks](../../apps/server/test/services/machines/provider-orchestration.test.ts)
compare a control and an installed provider through the same keyed launch,
suspend, reconcile, resume and removal. Tested Valibot defaults and
refusal, rollback across linked offers, checkpoints, cancellation and
uncheckpointed cleanup. A separate grant accepts only a live creation
from the caller. An inert connection port saw the original key once,
not a replacement key, another plugin's request or a duplicate. The
executor did not run. A result after cancellation was discarded.

Both rows stay partial. Registration is activation-only. Connection is
narrower than an arbitrary bootstrap request and this test does not show
live installation, enrollment or reconnection. Cross-provider resource
lookup is still a review question. **240 implemented, 23 partial, 128
open** including 90 review proposals. No routing credit.

### Discovery by domain

The [usage registry](../../packages/plugin-pilots/usage/server.ts)
uses one selected provider, with inventory and measurement contributions
from multiple installations. [Installed checks](../../tests/integration/fake/usage-registry.test.ts)
exercise metadata-only enumeration, conflicting and incomplete declarations,
source-local IDs, malformed and failed answers, withdrawal, rollback and
provider selection. The [stock checks](../../plugins/provider-usage/server.test.ts)
still cover the existing refresh schedule, filtering and cache behavior.

Discovery stays **partial**. This proves a typed alternative for usage
sources, not migration of the stock reader, its account integrations or
unrelated discovery consumers. The retry and workflow pilots instead use
specific optional contracts. No generic discovery service or new
transport access. **240 implemented, 24 partial, 127 open** (90 review
proposals), no additional routing credit.

### Palette and composer commands

The [app collector checks](../../apps/app/src/lib/installed-service-apps.test.tsx)
compare registrations with the V1 palette alias and composer command.
They exercise palette availability, page-only bare keys, placement scopes,
text insertion, duplicate IDs, failed replacement, saved actions and
retirement during an async edit. The two app-local contracts share
command identity but not their authority. Neither receives the browser
SDK. The three paths remain partial for the rest of the V1 action context.
**240 implemented, 27 partial, 124 open** including 90 review proposals.
No routing credit.

### Home, overlay, thread and message display

[Installed app checks](../../apps/app/src/lib/installed-service-apps.test.tsx)
compare eleven registrations to the existing collector and exercise
two icon surfaces, including a live glyph swap and same-ID providers. They render
each component through the contributor's bindings, check both message
roles and nullable placement, and reject bad labels, orders, groups or
placement without publishing any part of a failed update. The app
passes the environment ID rather than the old one-field wrapper.
Message labels get no body. **253 implemented, 27 partial, 111 open**
including 90 review proposals. These are installed grants, not evidence
that stock renderers use them.

### Renderers and settings metadata

[App graph tests](../../apps/app/src/components/plugin/ServiceApps.test.tsx)
exercise the stock collector and original renderers, repeated targeted
opens, both file contents in a diff and the streaming fence input.
Duplicate languages across renderers, invalid metadata and collisions
between old and titled settings slots fail during preparation, not
after publication. An optional registration can withdraw and return
without leaving a stale reservation. A section-only consumer still
binds to the new settings version. Mobile headings and descriptions
render in the product component.

**258 implemented, 26 partial, 107 open** including 90 review proposals.
No new product routing credit.

### Frontend lifetime

[Mixed-generation checks](../../apps/app/src/lib/installed-service-apps.test.tsx)
hand a thread badge from a V1 content script to an app effect, replace
the effect and return to V1. They check stylesheet retention, aborted
signals, cleanup, stale handles, invalid values and failed drafts. V1
cleanup must not erase the incoming generation's badge.

The content-script row remains partial. Service effects start synchronously
after commit; they do not promise V1's stylesheet-ready barrier, numbered
scripts, asynchronous mount timeout or rollback of external work.
**258 implemented, 27 partial, 106 open** including 90 review proposals.

### Provider input controls

[App graph and picker checks](../../apps/app/src/components/plugin/ServiceApps.test.tsx)
cover separate machine and environment control slots with the same ID,
an unmatched owner, blocking and ready states, JSON copies, projectless
and existing-host placement, stale callbacks and withdrawal. The form
does not register, create or connect a machine. Provider-side parsing
remains authoritative.

**260 implemented, 27 partial, 104 open** including 90 review proposals.
No product routing credit.

### Pages and panel placement

[App tests](../../apps/app/src/components/plugin/ServiceApps.test.tsx)
render four regions for one page, project route state, isolate new-thread
parameters, and reject a conflicting path before publication. Three
partial rows: no dynamic page title or badge hooks, general action
context for a new-thread panel, or browser page handle. Keep V1 where
these are required.

The same suite projects the thread list and row identifiers, handles
header sizing, renders original sidebar items, dispatches a single
activation and refuses a stale destination. These three paths are partial
for the remaining V1 list hooks, bulk row data and sidebar administration.
**260 implemented, 33 partial, 98 open** including 90 review proposals.

### Thread context and timeline

[App checks](../../apps/app/src/components/plugin/ServiceApps.test.tsx)
exercise banner and card parts, duplicate IDs in both registration
orders, focus cleanup, expansion and thread switches. Context slots
remain partial for dynamic visibility. Timeline rendering covers local
extension kinds, provider defaults, exact agent tool names, isolated
payloads and delegation. The arbitrary V1 tool predicate stays on V1.
**260 implemented, 36 partial, 95 open** including 90 review proposals.

### Action menus

[App checks](../../apps/app/src/components/plugin/ServiceApps.test.tsx)
cover ordered thread and message entries, single and bulk targets,
disabled choices, message selection, edit and confirmation lifetimes,
draft conflicts and a pending invocation during replacement. Both rows
are partial. V1 retains data hooks, file attachments and broader action
contexts.

The same suite exercises footer actions and disclosures. A committed
effect can request a panel before publication. The host acknowledges
the command by sequence. Other installations and expired callbacks
cannot control it. Migrate either V1 button to the details action;
both rows remain partial for the broader V1 action context and ordering
of interleaved buttons and panels. **260 implemented, 40 partial, 91
open** including 90 review proposals.

### Composer layout

[Real composer checks](../../apps/app/src/components/promptbox/composer-contract.test.tsx)
select a service frame around the bundled editor and verify one
editor, draft continuity, pane focus, Enter routing and removal. No
frame competes for selection without a host editor. Partial: full
replacement editors and their upload, history, voice and text editing
APIs remain V1. **260 implemented, 41 partial, 90 open**. The remaining
open rows are policy proposals, not approvals.

## Five mixed servers (BB-104 / BB-105)

The scanner still finds 60/118 Context preview entries, five with a
legacy dependency. `mixed` includes their actual declarations, source
paths and work remaining. A removed exception, new mixed entry or
unresolved dependency must be reviewed. No review of an entire plugin
can substitute for the [installed replay](compatibility.md).

- Account Pool needs an availability contribution and state owner, not
  the right to choose the retry provider. Preserve setup and CLI behavior.
- Docs needs scoped note storage, mention registration and invalidation.
- Git must preserve silent watches and grouped invalidation; splitting
  those signals changes the number of renders.
- MCP Gateway still bridges catalog operations, host calls and tools.
- Workflows still bridges orchestration, setup, CLI and tools. Migrating
  the optional decision read alone does not remove those dependencies.

Keep separate records for pilots and bundled entries. No conversion,
retirement, publication or default change follows from this report.
