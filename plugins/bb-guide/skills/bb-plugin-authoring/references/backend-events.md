# Events, HTTP, RPC, realtime, and background work

### bb.events.on — lifecycle events

```ts
bb.events.on("experimental_thread.events", ({ thread, sequence }) => { ... });
bb.events.on("experimental_thread.parentChanged", ({ thread, previousParentThreadId }) => { ... }); // see backend-sdk.md
bb.events.on("experimental_thread.read", ({ thread }) => { ... });        // thread is now read
bb.events.on("experimental_terminal.input", ({ terminal }) => { ... });
bb.events.on("experimental_environment.removed", ({ removal }) => { ... });
bb.events.on("experimental_host.deleted", ({ host }) => { ... });
bb.events.on("thread.created", ({ thread }) => { ... });
bb.events.on("thread.active", ({ thread }) => { ... });
bb.events.on("thread.idle", ({ thread, lastAssistantText }) => { ... });   // lastAssistantText: final root reply of the latest turn, or null
bb.events.on("thread.failed", ({ thread, error }) => { ... });             // error: string | null
bb.events.on("thread.archived", ({ thread }) => { ... });
bb.events.on("thread.unarchived", ({ thread }) => { ... });
bb.events.on("thread.deleted", ({ thread }) => { ... });
bb.events.on("interaction.pending", ({ thread, interaction }) => { ... });
bb.events.on("message.queued", ({ entry }) => { ... });                    // entry: ThreadQueuedMessage
bb.events.on("message.dispatched", ({ entry }) => { ... });
bb.events.on("turn.failed", (event) => { ... });                           // ids + failure facts
bb.events.on("message.cancelled", ({ entry }) => { ... });                 // row deleted before dispatch
bb.events.on("experimental_thread.settled", (event) => { ... });           // one terminal outcome, below
```

**Events are announcements core makes.** Handlers run fire-and-forget after
the change, can never block or veto it, and their return value is ignored;
errors are caught, logged, and counted in `bb plugin list` handler stats. The
surface that asks is `bb.experimental_hooks`, below.

**Keeping a record per run? Close it from `experimental_thread.settled`.** It
fires with every `thread.idle` (`outcome: "completed"`, `lastAssistantText`),
`thread.failed` (`"failed"`, `error`), `thread.archived` (`"archived"`) and
`thread.deleted` (`"deleted"`), and with every `message.cancelled` whose thread
still exists (`"cancelled"`, `entry`; check `entry.originPluginId` to see
whether it was your message). `switch` on `event.outcome` with no default so a
new outcome fails your typecheck instead of leaving a run open.

Nineteen events. The seven `thread.*` ones are thread lifecycle.
`interaction.pending` fires after core commits a pending interaction row. The
three `message.*` ones fire once per row: when a dispatch is queued behind a
wait (again when its wait or `sendAt` is rewritten), when a row's waits clear
and it dispatches (every row of a grouped dispatch), or when a row is removed
before it dispatched (the user deletes it, or an edit discards a retry). Every
listener sees every queued row, so a plugin that only wants its own filters on
`entry.waitingOn?.kind === "plugin" && entry.waitingOn.pluginId === bb.pluginId`.
`message.cancelled` is the only signal for that removal: release resources held
for a waiting message (a sandbox mid-provision, a reserved slot) there.
Archiving or deleting the whole thread fires the thread event instead.

`turn.failed` fires after a turn failed and the thread has already landed in
`error`. Its payload (`PluginTurnFailedEvent`) is ids and failure facts only —
`threadId`, the failed turn's `requestId`, the provider `turnId` (null when the
failure never reached a turn), `errorInfo` (the failure's `ProviderErrorInfo`:
the provider's report, or the typed code of a request rejected at the door;
null when neither carried one), `inputAccepted` (whether the provider took the
input before failing), `rateLimits` (the latest `ProviderRateLimitState`, null
without windows), `attemptNumber` (1 on a first failure, 2 on the first
retry's) and `originPluginId` (the plugin that sent the message through
`threads.send` or `threads.spawn`; null for a user, agent, core, or retry).
No thread DTO and no message copy: a retry is asked for BY REFERENCE:

```ts
bb.events.on("turn.failed", async (event) => {
  if (event.errorInfo?.category !== "rate-limit") return;
  if (event.attemptNumber >= 5) return; // cap your own retries
  const resetsAt =
    event.rateLimits?.windows.find((w) => w.resetsAtMs !== null)?.resetsAtMs ??
    null;
  await bb.sdk.threads.retry({
    threadId: event.threadId,
    turnRequestId: event.requestId,
    // omit sendAt to attempt now
    ...(resetsAt === null ? {} : { sendAt: resetsAt + 15_000 }),
    reason: "Rate limited", // shown verbatim on the queued row
  });
});
```

`threads.retry` re-submits the failed turn without re-adding the user's
message: an input the provider never took (`inputAccepted: false`) is re-sent
verbatim, an accepted one is continued with a nudge. The next failure's
`attemptNumber` counts the retry. A future `sendAt` queues it; without one it
is attempted now, still through the `message.dispatch` hook. Core allows one
live retry per original turn and no ceiling beyond that — the cap is yours.

The seven `thread.*` events carry `thread`, the same DTO
`GET /api/v1/threads/:id` serves, and reach every loaded plugin regardless of
sidebar visibility. `thread.active` fires when an applied lifecycle
transition enters the running `active` state. `thread.archived` fires after a
thread is archived, including cascade archives (archiving a parent archives
its children too, each with its own event). `thread.unarchived` fires after a
thread comes back; nothing is provisioned at that moment — an environment
provider that tore its folder down is asked for one again when the thread
next needs to run, so this is where to start warming one up.

Events that occur while your plugin is unloaded are not replayed. Register
handlers first, then reconcile tracked threads once at startup, with
idempotent handlers. Avoid polling thread state for lifecycle changes.

`thread.created` fires on row creation, so the first user message is not
always in the timeline yet. To react to a thread's content, listen on
`thread.active` or `thread.idle`, then read the messages with
`bb.sdk.threads.timeline`. Work you do in a handler — including
`bb.sdk.threads.update({ threadId, title })` — cannot delay or interrupt the
thread's turn.

`experimental_thread.events` notifies that the thread event sequence advanced,
at most once per second per thread, with the latest sequence and thread DTO
(and a final pending update after continuous output). Reading history does not
notify. Read contents with `bb.sdk.threads.events.list`.

`experimental_terminal.input` fires after nonempty real user input is forwarded to a
terminal. Its public terminal DTO includes hostId; keystrokes are not included. Output,
keepalives and opening a terminal do not count.

`experimental_host.deleted` fires once after a machine is removed, whether a user
removed it or its machine provider finished tearing it down. `host` is the public
host DTO as it was at removal; `bb.sdk.hosts.get` answers 404 for it afterwards, so
drop any per-host state here.

`experimental_environment.removed` fires after an environment provider's
removal succeeds and is committed. `removal` holds `environmentId`,
`removedAt`, and the pre-removal `hostId`, `path`, and `providerOwnedPath`.
Provider success does not guarantee the path was deleted. Delivery is
ephemeral, so reconcile external state on startup, reconnect, and
periodically.

### Server Context decisions (SDK 0.6.322+)

Declare `inject: ["message/beforeDispatch"]` and register
`ctx.on("message/beforeDispatch", handler)` during apply. The event uses the
registry and decision rules below. Read `submission`, not
`experimental_submission`. For wakeups also inject `threads` and call
`ctx.threads.queue.recheck()` after activation. The separate
`thread/beforePurge` decision retries automatically. See backend-context.md.

### bb.experimental_hooks — the dispatch checkpoint

**Hooks are questions core asks.** Core stops, hands your handler a context, and
acts on what you return. `"thread.delete_finalize"` is in backend-sdk.md; this
one, `"message.dispatch"`, is the admission checkpoint every message passes
through exactly once per attempt: a thread's first message, a follow-up, a
steer, a drained queue row, a retry of a failed turn. Two members: `on` answers
the question, and `recheck("message.dispatch")` asks core to ask it again.

```ts
bb.experimental_hooks.on("message.dispatch", (ctx) => {
  // ctx.thread (always present — creation is unhooked, so the row exists),
  // ctx.attempt ("start-turn" | "join-turn"),
  // ctx.project / ctx.environment / ctx.host / ctx.environmentIntent,
  // ctx.input.blocks + ctx.input.text,
  // ctx.requestedExecution, ctx.executionSources, ctx.origin /
  // ctx.originPluginId / ctx.parentThreadId,
  // ctx.initiator ("user" | "agent" | "system" | "mixed") + ctx.senderThreadId,
  // ctx.queuedMessages (all queued rows in dispatch order, else []),
  // ctx.experimental_submission (plugin-owned composer data, else null).
  if (isBlocked(ctx.input.text)) return { action: "reject", message: "…" };
  if (atCapacity()) return { action: "wait", reason: "4 of 4 running" };
  return { action: "proceed" };
});
```

`ctx.queuedMessages` contains every queued row in the dispatch, in order, or
an empty array for an inline attempt. Each row carries its own content,
`initiator` and `senderThreadId`. `ctx.input` is the combined input; the hook
returns one decision for the entire group, preserving send-together behavior.

`ctx.initiator` summarizes the authors: `user`, `agent`, or `system` when all
messages share that category, and `mixed` when categories differ. Two different
agents still yield `agent`. `ctx.senderThreadId` is the sender ID shared by all
messages, null when none of them has a sender, and `"mixed"` when they
disagree — so null still means a human typed it rather than bb being unsure.
Individual rows never report `mixed`. A queued thread-start preserves its
requester's author; a retry is `system` with no sender.

`ctx.origin` and `ctx.originPluginId` are stored with the queued row and remain
stable across re-attempts. For grouped dispatches they describe the first row.

The context is `MessageDispatchHookContext` (`ctx.attempt` is
`PluginDispatchAttemptKind`, `ctx.input` is `PluginDispatchInput`,
`ctx.requestedExecution` is `PluginDispatchExecution` and `ctx.executionSources`
is `PluginDispatchExecutionSources`); the return value is
`MessageDispatchHookDecision`. `PluginHooks`, `PluginHookSignatures` and
`PluginHookHandler` type the registry itself.

The hook pass runs before scheduling, thread, environment, host, and interaction
waits. Plugin policy therefore sees each submission before operational state
can defer it. `experimental_submission` is present only on the initial
composer submission; a plugin that waits can recognize later attempts through
`ctx.queuedMessages.some(message => message.waitingOn?.kind === "plugin" &&
message.waitingOn.pluginId === bb.pluginId)`.

Decisions are `proceed`, `wait` (`reason`, optional `recheckAt` epoch ms, when
core's due sweep re-asks; the row's own `sendAt` stays the sender's scheduled
time, and the message never dispatches before it) and `reject`
(`message` shown to the user; the caller gets a 409 `dispatch_rejected`). A
handler decides; it never rewrites the dispatch it is deciding about.

A `wait` QUEUES the message as a row whose `waitingOn` names your plugin and
carries your reason verbatim. The row sits in the thread's queue with a card, a
Send-now and a Cancel — the same row a user's own queued message uses.

**Where a wait is visible.** In two places, and neither is the timeline:
the queued card above the composer, which shows your reason, and the thread's
sidebar row, which shows a clock while the thread holds queued work and is not
itself running. Queueing appends no thread event, so a `wait` never writes
anything into the transcript the model or the user reads back.

**How a wait clears.** You never release a row — you ask core to re-decide it.
It clears when your `recheckAt` comes due, when any plugin calls
`bb.experimental_hooks.recheck("message.dispatch")`, or when the orphan sweep
clears a wait whose plugin stopped running. Every one of those re-runs the full
pass, including your own handler, so a still-blocked message re-queues. The
user's Send now skips the hook pass and dispatches the row even while your
handler would wait or reject.

```ts
// The condition your waits depend on changed. Ask core to re-ask.
await bb.experimental_hooks.recheck("message.dispatch");
```

Core owns the re-draining and the clock — `recheckAt` due, the thread's own turn
ending, the environment becoming ready, an interaction settling — and you own every
other condition your waits depend on. A recheck re-attempts every plugin-queued
row in queue order, so an unwarranted call is safe; bursts coalesce and
per-thread pacing keeps a blocked plugin from being re-asked in a loop.

### Environment providers: core-owned lifecycle

Register resource operations with `bb.experimental_environments.register`.
Core owns launch attempts, cancellation, retry timing, attachment, retirement,
and removal; providers must not keep duplicate launch records or call
`sdk.environments.delete` to drive retirement. `icon` accepts host glyphs,
plugin-relative assets, and this plugin's declared namespaced icons, and
`app.slots.experimental_providerIcon` with `providerKind: "environment"` can
override it. The `@get-bb/plugin-sdk/environment-provider` entry exports the
operation types.

```ts
bb.experimental_environments.register({
  apiVersion: 2,
  id: "personal-workspace",
  displayName: "Personal folder",
  description: "Create a personal directory without a project.",
  icon: "Folder",
  requires: { projectless: true },
  async create({ host, pathKey, report, signal }) {
    report.step("Creating directory");
    const { path } = await client.call(
      "createWorkspace",
      { pathKey },
      { hostId: host.id, signal },
    );
    return { status: "created", path, ownsPath: true };
  },
  async remove({ hostId, path, pathKey, signal }) {
    await client.call("removeWorkspace", { path, pathKey }, { hostId, signal });
    return { status: "removed" };
  },
});
```

`requires` declares four project facts. Every provider runs on the selected
machine; `projectCheckout` requires that machine's project directory;
`gitCheckout` implies `projectCheckout` and requires a committed git checkout;
`gitRemote` supplies the project's remote; `projectless` offers the provider
only outside projects and cannot combine with project requirements. Core
validates eligibility before creating the thread, and the operation contexts
are typed from `requires` and `inputs`. Discovery scoped to a machine omits
providers whose requirements are unmet; unscoped discovery includes providers
structurally eligible on any persistent machine.

`inputs` is an optional Standard Schema validator (including zod); core
parses the request and stores the parsed JSON, with schema defaults filled.
No schema means `inputs: null`. Parsed inputs are persisted on the environment
and are readable by every plugin through the SDK, including after the
environment is destroyed. They are configuration, not a credential store;
keep credentials in secret settings. A schema that does not accept `{}` needs
a frontend control: the `experimental_environmentProviderInputs` slot
(frontend-core-slots.md).

`availability` may return available, setup-required with a message, or
unavailable with a message for a project and machine; pickers probe it in the
background, and core checks it again for the selected provider and machine on
every thread creation. `validate` may accept or refuse
(`{ action: "refuse", message }`) the same request before a thread exists,
using the resolved project, host, checkout, remote and inputs. The optional
`locate({ host, projectCheckout, inputs })` answers `{ path, reuse }` or null
before create: core claims the path, `reuse: true` joins the environment
recorded there, otherwise create runs and core folds its result into that
environment when create returns the same path; returning another
environment's path without locating it fails. Create waits for startup
registrations to settle, then rejects an unknown provider id; existing threads
wait if their registered provider disappears. `bb.experimental_environments.recheck()`
re-asks this plugin's waiting provisioning now instead of at its scheduled time.

`create` receives the resolved facts, the `environment` and its steps,
monotonic attempt, `pathKey`, `report`, and an abort signal, and always builds a fresh environment. It is one long call with no
overall timeout and must be idempotent for `pathKey`: after a process or plugin
restart, core calls it again with the same attempt and pathKey. Return `created`
with `path`, explicit `ownsPath` and optional `mergeBaseBranch`, or `failed`
with a message. When core reuses an environment row your provider already owns
at that path, a reported `mergeBaseBranch` replaces the recorded one, `null`
clears it, and omitting it keeps it; a failed create is terminal, and a retry is
an explicit new attempt on the same environment row after cleanup. `report.step`
and `report.log` stream durable progress while the call runs.

Experimental: a `created` result (also from `restore`) may list `additionalPaths`, this environment's own folders outside `path` as `{ path, replaces? }` (sibling checkouts); threads there can write each absolute `path`, core stores them as `Environment.additionalPaths` (`replaces` is `null` when absent), and omitting the field on a reused environment keeps the list. `replaces` names the project folder (`bb.sdk.projects.sources.experimental_folders`) an entry stands in for, such as the repository it made a worktree of; threads in the environment no longer get that shared folder. `setup(path, { folders })` runs each folder's setup first, in order, and its teardown after `path`'s, in reverse. See docs/api_to_audit.md.

Core claims a provider's directory through `locate` or `setup(path)`.
`bb.sdk.environments.list({ hostId, path })` compares stored paths without
contacting hosts.

A thread whose environment was destroyed gets it back only when the user asks
for a restore and the provider declares the optional `restore`: it receives
the same facts, with the inputs the environment was created with, plus
`previous: { environment, resource }` describing the removed environment, and
decides what restoring means, such as checking the recorded branch out again.
Without it, core never rebuilds a destroyed environment and its threads report
it unavailable.

A created result may carry a private JSON `resource` capped at 16 KiB. Core
stores it on the environment row and never includes it in responses or
events; restore and removal receive it, and completed removal clears it. On
cancellation core aborts create, waits for it to stop, then calls `remove`
with nullable `environment`, `hostId` and `path`, plus `pathKey`, `resource`,
`attempt`, `report`, and a new signal. Remove must clean everything for the
pathKey even when create never returned a path, and returns removed or
failed(message). Failed removal persists and retries after 60 seconds.

The optional `policy` sets `retireGraceMs` (five minutes by default; null keeps
the environment indefinitely) and `pathKeys` (`"per-environment"` by default, or
`"per-attempt"`). Retirement starts after the last live thread archives or is
deleted; rebuilds use fresh path keys. Environment responses expose only the
read-only lifecycle projection: phase, retireAt, and teardown
status/attempt/message.

Core runs `.bb-env-setup.sh` on the environment's host after `create` returns
`ownsPath: true`, or earlier when a version-2 create calls `setup(path)`, and
`.bb-env-teardown.sh` before `remove`; providers never run these hooks
themselves, and attached paths (`ownsPath: false`) never run them. Each
has a 15-minute timeout, and its output goes to the launch report. Setup
failure fails the launch. Teardown failure is reported, and removal continues
only after the script is confirmed terminated; if a daemon restart loses that
confirmation, core reports an unknown outcome and blocks automatic cleanup
instead of rerunning the script. Provider-specific preparation runs inside
`create` first (for example, Worktree copies `.worktreeinclude` files).

### bb.http — HTTP routes

`bb.http.route(method, path, handler, { auth? })` mounts an exact-match route
at `/api/v1/plugins/<id>/http/<path>`. The allowed methods are `GET`, `POST`,
`PUT`, `PATCH`, `DELETE`, `HEAD`, and `OPTIONS`. The path must start with `/`.
The router treats `:` and `*` literally. A Hono handler returns a `Response` or `Promise<Response>`.
Auth modes:

- `"local"` (default) — a signed-in caller (anyone while Require sign-in is
  off) with no `Origin` or a BB app origin; non-GET must be `application/json`.
  `experimental_oauthScope: "<scope>"` also admits gate OAuth clients with it.
- `"token"` — requires the per-plugin token (`bb plugin token <id>`;
  `--rotate` generates a new one, invalidating the old) via the
  `x-bb-plugin-token` header or `?token=`. Right for external scripts
  and machines you control.
- `"none"` — no checks. ONLY for webhooks that verify their own signature
  (e.g. Slack's `x-slack-signature` HMAC) inside the handler.

Inside an HTTP route, `bb.http.experimental_caller(context)` reports core's caller: `{ kind: "owner", serverHostId }`, `{ kind: "machine", hostId }`, or `{ kind: "other" }`. For an owner, `serverHostId` identifies the daemon sharing the server data directory (null if unknown), not the owner device. A Connect machine without one matching enrolled host has a null `hostId`. Check a non-null host ID when binding a credential to a machine. This adds no authorization to the route itself.

`bb.http.experimental_websocket(path, handler, { auth? })` uses the same path
namespace and auth modes. A plain GET does not invoke it, so HTTP and WebSocket
routes may share a path. The handler receives `request`, `url`, and `headers`
and returns `onOpen`, `onMessage`, `onClose`, and/or `onError`. Messages are
strings or `Uint8Array`; reload and disable close old-generation sockets 1012.

```ts
bb.http.experimental_websocket(
  "/events",
  ({ headers }) => ({
    onOpen: (socket) => socket.send(headers.get("x-request-id") ?? "none"),
    onMessage: (socket, data) => socket.send(data),
  }),
  { auth: "token" },
);
```

### bb.rpc — the frontend data plane

Define method names plus runtime input/output schemas once, then register
handlers against that contract. Schemas use validator-neutral Standard Schema
v1 (Valibot, Zod 4, etc.). The server RPC boundary validates input
before it invokes the handler. It validates output before serialization.
Handler parameters and return values are inferred from the schemas.
Method names can use dot-separated segments with letters, digits, `-`, and `_`.

```ts
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const rpcContract = defineRpcContract({
  listIssues: {
    input: z.object({ filter: z.string().optional() }).strict(),
    output: z.object({ issues: z.array(z.object({ id: z.string() })) }),
  },
  status: {
    input: z.null(), // null input lets the frontend omit the argument
    output: z.object({ ready: z.boolean() }),
  },
});

export default function plugin(bb: BbPluginApi) {
  bb.rpc.register(rpcContract, {
    listIssues({ filter }) {
      return { issues: listCachedIssues(filter) };
    },
    status() {
      return { ready: true };
    },
  });
}
```

In `app.tsx`, import only the backend contract's type. The backend module and
its dependencies are erased from the frontend bundle:

```tsx
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";

function IssuesButton() {
  const rpc = useRpc<typeof rpcContract>();

  async function loadIssues() {
    const { issues } = await rpc.call("listIssues", { filter: "open" });
    return issues;
  }

  return <button onClick={() => void loadIssues()}>Load issues</button>;
}
```

Each handler's context names the calling plugin and the bb user the call acts
for; see "Calling another plugin's RPC" in `backend-sdk.md`.

The wire envelope is `{ ok: true, result }` or `{ ok: false, error }`.
Failures use stable codes: `invalid_json`, `invalid_input`, `handler_error`,
`invalid_output`, `non_json_result`, and `unknown_method`; validation failures
also carry normalized `{ message, path? }[]` issues. Unknown methods return
404, invalid JSON/input 400, handler/output/serialization failures 500. Before
a handler runs: `plugin_not_found` 404, `plugin_not_running` 503, `invalid_caller` 403, `forbidden_origin` 403, `unsupported_media_type` 415.
Throw `new experimental_PluginRpcRefusal({ code, message, issues? })` from
`@get-bb/plugin-sdk` for expected refusals: `forbidden` → 403, `not_found` → 404,
`conflict` → 409, `invalid` → 422. Codes and optional `PluginRpcValidationIssue[]` issues reach callers in the error envelope.
Refusals do not increment handler error counts or change status detail.
A refused mutation rejects and rolls back shared optimistic updates. `bb plugin rpc call` prints the code and message and exits non-zero.
Results must be strict JSON values: cyclic objects, bigint,
undefined/functions, class instances, symbol keys, and non-finite numbers are
rejected rather than coerced or silently dropped.

### bb.realtime

`bb.realtime.publish(channel, payload)` broadcasts an ephemeral
`{ type: "plugin-signal", pluginId, channel, payload }` message to every
connected client. The channel must be non-empty. V1 has no server-side channel
subscriptions. The frontend hook `useRealtime(channel, handler)` filters the
messages. The payload must be JSON-serializable; `undefined` becomes `null`.
Nothing is persisted. Publish state-change signals and let the frontend
refetch through RPC.

### bb.background — services and schedules

```ts
bb.background.service("worker", {
  async start(signal) {
    while (!signal.aborted) {
      await doWork();
      await sleep(60_000, signal);
    }
  },
});
bb.background.schedule("sync", "*/5 * * * *", async () => {
  await syncNow();
});
```

- A **service** starts after the factory completes and must resolve when
  `signal` aborts (reload/disable/shutdown). A crash restarts it with
  capped exponential backoff.
- A **schedule** is a 5-field cron (server-local time) on a durable row. Due
  times missed while bb was down, the plugin unloaded, or a run still going
  get one catch-up run; runs never overlap or delay other schedules.
- Semantics differ on throw: a service throwing `NeedsConfigurationError`
  transitions the whole plugin to `needs-configuration` and stops
  restarting until the next load; a schedule throw (any error) only lands
  in the schedule's `last_status`/`last_error` shown by `bb plugin list`.
- `NeedsConfigurationError` is matched **by name**, so no runtime import is
  needed: `throw Object.assign(new Error(msg), { name:
  "NeedsConfigurationError" })`. Pair it with `bb.status.needsConfiguration`
  in the factory so an unconfigured plugin reports itself instead of
  crash-looping:

```ts
const initial = await settings.get();
if (!initial.apiKey)
  bb.status.needsConfiguration(
    "Set apiKey with `bb plugin config <id> set apiKey <value>`.",
  );
```
