# Which plugin APIs belong on Context events?

SDK 0.6.330. All five direct candidates now use Context events.
Eight need a narrower listener scope first. Stable APIs and compiled bundles
keep their contracts.

## Reproduce the inventory

```sh
pnpm exec turbo run build:types --filter=@get-bb/plugin-sdk
pnpm --silent plugin-sdk:parity --dispatch > dispatch.json
jq '.apis[] | select(.status == "move" or .status == "scoped")' dispatch.json
```

Use `--check` to omit the plugin scan or `--prefix ctx.agents` to narrow the
output. Ordinary parity output is unchanged. The report includes every
public key enumerated by [the compiler walk](../../packages/plugin-sdk/scripts/parity-surface.mjs)
plus the listener members found on the returned settings and remote host
handles. The [classification rules](../../packages/plugin-sdk/scripts/dispatch-inventory.mjs)
are separate from the stable-to-Next parity decisions. This is a review
of the plugin SDK, not every callback inside bb or plugins' private APIs.

| Surface                           | Runtime methods and properties | Other public keys |             Returned listeners |
| --------------------------------- | -----------------------------: | ----------------: | -----------------------------: |
| Stable server, app and host       |                            392 |             2,757 | Included in exported contracts |
| Next server, app, worker and call |                            311 |               457 |                              3 |

The 3,920 records include
re-exports, handles, types, testing helpers, member declarations and the
runtime paths that expose them. `scoped` (16 keys) covers eight callbacks. `existing` (67)
means an event route exists, not that
all plugins use it. `internal` (23) means only the host implementation
might benefit. `keep` (918) includes the remaining runtime paths and
reviewed near misses. `not-selected` (2,896) is the remaining declaration
index, not a claim that arbitrary future contracts were audited.
`consumers` are static references in first-party entries; inspect
`ambiguousConsumers` too. A missing match is not proof of dead code.
The tables also account for contextual methods, event unions, closure
arguments and older aliases not represented as individual runtime paths.

## The dispatch rule

The owner asks a question or reports an occurrence, and listeners attach
with `ctx.on` or `ctx.once`. The **owner** chooses delivery, not the
subscriber. Keep the current plugin's grants, identity, lifetime and
exception boundary. Registering does not confer permission to send an
event. Do not broadcast requests containing private per-plugin data.

The reference is [Cordis 4.0.0-rc.15](../../tests/cordis-trial/package.json),
in particular [EventsService](https://unpkg.com/cordis@4.0.0-rc.15/lib/index.js).
[The comparison](../../tests/cordis-trial/serial.test.ts) exercises bb and
Cordis with the same order, removal, once, nullish and false cases.

- **serial** awaits each listener until a non-nullish answer. False and
  zero stop it. To collect contributions the owner validates and records
  each answer then continues with undefined. No public collect API.
- **bail** is the synchronous first-answer version. **waterfall** wraps the
  next operation. Neither means concatenate, merge or run every callback.
- **parallel** waits for all and aggregates failures, not return values.
  **emit** is notification. Upstream emit is synchronous; bb's existing
  awaited private and projected notifications keep their delivery contract.
  We match the decision dispatch semantics, not the entire Cordis ABI.
- A command addressed to a specific owner, a durable read, a lease, or a
  registration with identity and metadata is not just an event.

## Already on the listener path

| Existing API                                            | Context route                                               | Policy that must survive                                                                                                                              |
| ------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bb.events.on`                                          | `ctx.on` / `ctx.once` for the 19 names below                | Preserve source filters, catch-up gates and per-plugin error isolation.                                                                               |
| `bb.onInstall`                                          | `plugin/install`                                            | Fresh user install only. Not reload, enable or bundled startup.                                                                                       |
| `bb.sdk.subscribe` on the server                        | Six resource changes plus connection below                  | Keep resource grants, IDs, reconnect metadata and listener signals.                                                                                   |
| `bb.realtime.publish`, app `useRealtime`                | Declare service events, owner `ctx.emit`, consumer `ctx.on` | Only declared ephemeral payloads. Validate on the existing wire. A component using a channel merely to refetch should usually observe a read instead. |
| `bb.experimental_hooks.on("message.dispatch", …)`       | `message/beforeDispatch`                                    | Ask in install order under the dispatch lock. Collect all waits, stop on first rejection. A failed or invalid decision fails the attempt.             |
| `bb.experimental_hooks.on("thread.delete_finalize", …)` | `thread/beforePurge`                                        | Ask everyone, keeping rows on any wait, error, invalid result or timeout. The next purge sweep retries.                                               |
| `bb.agents.experimental_contributeWorkspaceSources`     | `agent/workspaceSources`                                    | Await each plugin in ID order. Reject invalid results, failures and timeouts. Only session requests consume instructions.                             |

[Server lifecycle names](../../packages/plugin-sdk/src/internal/context-runtime.ts):
`environment/removed`, `host/deleted`, `terminal/input`,
`thread/events`, `thread/parentChanged`, `thread/read`, `thread/settled`,
`thread/created`, `thread/active`, `thread/idle`, `thread/failed`,
`thread/archived`, `thread/unarchived`, `thread/deleted`,
`interaction/pending`, `message/queued`, `message/dispatched`,
`message/cancelled`, `turn/failed`. The notification `message/dispatched`
is not a place to deny a send. `thread/deleted` is not physical removal.

[Resource subscriptions](../../packages/sdk/src/realtime-types.ts):
`thread/changed`, `project/changed`, `environment/changed`, `host/changed`,
`system/changed`, `system/configChanged`, `connection/changed`. App snapshot
observation and private `local/…` events are separate. A worker's local
listeners belong to the worker, not an individual RPC call.

[Dispatch](../../apps/server/src/services/threads/dispatch-hooks.ts) and
[purge](../../apps/server/src/services/threads/thread-purge.ts) use the same
[ordered primitive](../../packages/plugin-sdk/src/local-events.ts) as
private serial events. V1 and Next share a slot per owner per checkpoint.
Only the server may ask. This is not a new queue or a public broadcast.

## Migrated: five server registrations

These registrations have a well-defined caller, a typed payload and a
result policy. Use the event name in `inject`, then `ctx.on` or `ctx.once`.
Pass `{ providerId }` as the third argument for provider listeners. Do not drop
the grant, selection key, owner validation, cleanup or source attribution.

| Stable → previous Next                                                                         | Listener                                              | Dispatch and acceptance test                                                                                                                                                           | First-party references                                                              |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `bb.providers.experimental_contributeEnvHealth` → `ctx.providers.byId(id).contributeEnvHealth` | `provider/environmentHealth`, filtered by provider ID | Serial first valid non-null result in install order. Only eligible env contributors. Skip a failed resolver, never reveal another provider's inputs.                                   | Account Pool                                                                        |
| `bb.providers.experimental_contributeEnv` → `ctx.providers.byId(id).contributeEnv`             | `provider/environment`, same filter                   | Collect every valid contribution in order. Check per-name precedence, failure isolation, host selection and attribution. Never send env values over a general event channel.           | Account Pool                                                                        |
| `bb.agents.contributeInstructions` → `ctx.agents.instructions`                                 | `agent/instructions`                                  | Collect synchronous text or null in plugin-ID order. Preserve character budgets and how the prompt names sources.                                                                      | BB Guide, Connect, Custom Instructions, Memory                                      |
| `bb.agents.experimental_contributeMcpServers` → `ctx.agents.mcpServers`                        | `agent/mcpServers`                                    | Collect lists; preserve plugin-ID order, source and duplicate-name winner. One broken contributor must not suppress another.                                                           | MCP Gateway                                                                         |
| `bb.agents.configure` → `ctx.agents.configure`                                                 | `agent/configure`                                     | Evaluate once per owner with only that owner's metadata. Keep tool and skill selection, defaults on absence, failure behavior and instruction ordering. No shared mutable accumulator. | Ask User Question, BB Guide, BB Harness, Browser Automation, MCP Gateway, Workflows |

The Next registrations use the same owner records and contribution runners as V1.
The references include stable clients, not just migrated plugins.
See [the contribution runners](../../apps/server/src/services/plugins/plugin-service.ts),
[registration contracts](../../packages/plugin-sdk/src/backend-contract.ts)
and [agent call sites](../../apps/server/src/services/plugins/plugin-agent-contributions.ts).

## Scoped candidates: eight registrations

A plain global event would change behavior. Require a scope preserving the
original type, filter and disposal lifetime before removing these methods.

| Existing listener                                                                      | Required boundary                                                                                                                                                          | Evidence / first pilot                                                          |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `PluginSettingsHandle.onChange` / `ctx.settings.define(…).onChange`                    | Settings definition and inferred descriptor values. Deliver next and previous, not just a dirty bit.                                                                       | BB Guide, Connect, Custom Instructions, Provider ACP, Provider Retry, Workflows |
| `ExperimentalHostClient.experimental_onWorkerExit` / `ctx.remote.host(…).onWorkerExit` | Owning plugin's worker, host ID, unexpected exit only. No notification on graceful replacement.                                                                            | Browser Automation, Keep Awake                                                  |
| `ExperimentalHostClient.experimental_onSignal` / `ctx.remote.host(…).onSignal`         | Declared signal schema, plugin, worker generation and host. Preserve validated one-way delivery.                                                                           | Environment Git Worktree and Project Checkout                                   |
| `PluginBrowserBbSdk.subscribe`                                                         | Only actual transitions under the current app, session and resource ID, not a substitute for a snapshot or connection-state read.                                          | Verify reconnect and resource switching before adding a projection.             |
| `PluginComposerApi.onSubmitted`                                                        | Only the initiating composer, including successful queued submission. Not failure, draft clearing or a neighboring editor. Old `experimental_onSubmitted` is an ABI alias. | Agent Annotations                                                               |
| `ExperimentalPluginBrowserPage.onMessage`                                              | The current tab and plugin's isolated world. Stop on tab removal, replacement or unmount.                                                                                  | Agent Annotations                                                               |
| `ExperimentalQuestionFormHost.registerChoiceHandler`                                   | Focused pane and active form only. Latest registration wins; false means unhandled, not permission to ask an older owner.                                                  | Test nested forms and shortcut focus.                                           |
| `ExperimentalQuestionFormHost.registerActionHandler`                                   | Same last-owner rule, including keyboard focus inside form text fields.                                                                                                    | Test removal and restoration of the previous owner.                             |

References: [worker contracts](../../packages/plugin-sdk/src/host-contract.ts),
[host client](../../packages/plugin-sdk/src/remote.ts) and
[app callback scopes](../../packages/plugin-sdk/src/app-contract.ts).

## Internal reuse only

- Tool sources: `bb.agents.experimental_registerToolSource` /
  `ctx.agents.toolSource` could use ordered collection for **list**. Keep
  namespace validation, collision handling, presentation and the routed
  **execute** method on the source.
- WebSocket `onOpen`, `onMessage`, `onError`, `onClose` could share a
  socket-local dispatcher. Keep the route, caller, handshake, authentication
  and connection lifetime. Not a global plugin event.
- Provider bridge `handleLine`, `onClose`, `onSigint`, `onSigterm` and
  server bridge host `emit` are process- or session-local. Never move
  protocol ordering or raw frames to a public listener.

## Keep distinct

| Tempting replacement                                                                                                                                                  | Why it is not an event                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bb.experimental_hooks.recheck` → `ctx.threads.queue.recheck()`; environment and server-access rechecks                                                               | Commands to schedule work. The queue promise acknowledges scheduling; physical removal has no manual recheck.                                                             |
| `bb.onDispose`, `ctx.effect`, app content script mount, worker disposal, signals and leases                                                                           | Owner-bound resource cleanup, reverse ordering and cancellation, not best-effort notifications.                                                                           |
| `bb.background.service` / `schedule`, worker retain, `experimental_watch` / `call.watch`, desktop browser subscribe                                                   | Supervision, clock, setup, initial snapshot, errors or a disposable resource. A callback alone does not replace that contract.                                            |
| Host `experimental_emitSignal` / `call.emitSignal`, RPC registration, service methods, discovery and HTTP                                                             | Explicit destination, validation, permissions and request/response or transport semantics. Receiving an event does not turn sending into unrestricted emit.               |
| `experimental_whileWatched`, invalidation, watch/refresh, `Observable.subscribe`, `observe`, React reads, `useRealtimeConnectionState`, thread event list/wait/follow | Demand, current values, repair or durable sequence/cursor. A transient event cannot reconstruct missed state.                                                             |
| `ctx.use`, `inject`, `provide`, app services, optional providers and lookup                                                                                           | Dependency availability owns activation, withdrawal and lifetime. A notification alone cannot enforce a dependency.                                                       |
| Tools and CLI commands, providers, environment/machine/server-access/AI providers, mentions, interaction requests                                                     | Registries carry identity, selection, discovery, validation, progress, cancellation or execution contracts. Keep operations with their owner.                             |
| All 36 stable `app.slots.*`, commands, icons, composer customization, sidebar registrations and Next slot declarations                                                | Render placement, visibility, state, shortcut arbitration, editor identity and action execution. Keep scoped inputs, React props, DOM callbacks and activation functions. |
| Other thread, project, host, storage, logging, platform, navigation, SDK and worker calls                                                                             | Commands, queries, metadata or capabilities. A method named `files.onHost` selects a machine; it is not a listener.                                                       |

The report is a review tool, not automatic authorization or migration.
Do not remove a V1 surface or announce parity based on a pattern match.
Each proposed migration still needs the [regression checks](regression.md).
