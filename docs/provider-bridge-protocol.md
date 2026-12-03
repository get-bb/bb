# The bb Provider Bridge Protocol

The one JSON-RPC contract between the agent runtime and every provider
bridge process. Message schemas live in `@bb/provider-bridge-protocol`
(published to plugins as `@get-bb/plugin-sdk/provider-bridge`) and are the
source of truth for both sides; this document adds what schemas cannot
express — the division of labor and the grammar: **the bridge knows the
dialect, the runtime knows the timeline.** A bridge parses its provider's
traffic into a narrow grammar of semantic deltas (`thread/delta`); the
runtime's delta assembler owns every timeline invariant — id minting,
turn/item lifecycle, ordering — and constructs the canonical `ThreadEvent`s.
The conformance kit enforces the testable rules against every bridge in CI.

The provider declaration, handshake summary, vocabulary, and presentation
contract are in [provider-plugin-api.md](provider-plugin-api.md); building,
packaging, and testing a bridge is in the bb-plugin-authoring skill
(`plugins/bb-guide/skills/bb-plugin-authoring/references/providers.md`).

## Where a bridge lives

A bridge is the `experimental_providerBridge` export of its plugin's
**`bb.host` artifact** ([provider-plugin-api.md](provider-plugin-api.md) §2),
not a program. The daemon runs it through a bootstrap that owns everything
outside the protocol: argv, the plugin-scoped `dataDir`/`tempDir`, the
bounded stdin framing, and the signals. The bundle is self-contained (only
node builtins stay external) and compiles only against the published
`@get-bb/plugin-sdk/provider-bridge` (plus `/testing` for its tests).
First-party bridges use exactly this path —
`plugins/provider-codex/src/bridge/bridge.ts` is the largest worked example,
and `examples/plugins/echo-provider` the smallest.

## Transport

Line-delimited JSON-RPC 2.0 over the bridge process's stdin/stdout, in both
directions. Requests and responses are discriminated on the presence of
`method`, never on result shape. The two directions use independent id
spaces.

Hygiene rules:

- An undecodable or schema-invalid request is answered with
  `INVALID_PARAMS (-32602)` carrying the validation issues. Never silently
  dropped — a dropped request is an undebuggable 30-second timeout.
- An unrecognized method is answered with `METHOD_NOT_FOUND (-32601)`.
- Anything written to stdout that is not protocol traffic is ignored by the
  reader; bridges must guard stdout against stray writes.

## Versioning and capabilities

`initialize` exchanges `{protocolVersion, capabilities}` in both directions.
The current version is **2**; the runtime rejects a bridge answering another
version with a legible startup error. The version bumps only for breaking
changes; everything additive rides capability tolerance: unknown methods
answer `-32601`, unknown notifications are ignored, unknown capability fields
pass through. Bridges version with their plugin, not with the daemon.

Handshake capabilities are **session-behavior facts** (`sessionRestore`,
`threadArchive`, `threadRename`, `threadGoalClear`, `mcpSignIn`, `fork`,
`approvalEnforcedBy`, `grammarVersions`, `steerMode`, `skills`, `mcpServers`). They are
reported by the code that implements them, so they cannot drift from
behavior. The runtime never sends a capability-gated method to a bridge that
did not advertise it. A handshake fact may only _narrow_ what the provider's
declaration advertises (a declared fork affordance can turn out unavailable
for this agent), never widen it.

`grammarVersions` is the inclusive `[min, max]` range of the `thread/delta`
grammar the bridge speaks, which is how the vocabulary can change without a
protocol bump. The runtime states its assembler's range in the `initialize`
params and both sides use the highest common version. The assembler speaks
**v3 only** (`[3, 3]`), so a bridge reports `[3, 3]`; a range that misses 3 —
including the `[2, 2]` default of a bridge that omits the field — is refused
at spawn with a legible error.

`steerMode` declares how the bridge delivers `turn/steer` while a turn is live
(`inject` feeds it into the running model loop; `queue`, the default, holds it
for the next prompt boundary). It is recorded, but nothing in the runtime,
server, or clients acts on it yet: the runtime sends `turn/steer` either way,
and a steer whose turn is gone is dropped on the bridge's `staleTurn` recovery
hint whatever the mode.

`turn/steer` carries `interrupt`. `false` means the message must not stop
work the agent is doing: bb notices (a child thread finishing, a detached
tool's result) and messages one agent thread sends another. A bridge that can
put the message into the running prompt does so either way. One that can only
deliver it by cancelling the prompt (an ACP agent without steering) holds an
`interrupt: false` steer until the prompt ends and sends it as the next prompt
in the same turn, without a cancel. A runtime that predates the field leaves
it out, which means `true`.

The sessionless `provider/health`, `provider/usage`,
`provider/installation/status`, and `provider/installation/run` methods are
different: their support is declared by each provider through
`bb.providers.register` (`maintenance`), so the server can skip an
unsupported host probe and clients can omit providers that never expose usage
or installation management before a bridge has started. A shared bridge may
declare health or usage for every provider it owns and still return
`{ supported: false }` for one provider id; a successful usage result may
likewise contain an empty `windows` array.

Installation has a split execution boundary. The bridge owns
provider-specific discovery, version/source comparison, and the
install/update decision. `provider/installation/status` returns that state
plus a display-only command. A status request may include a typed operation
requirement such as `thread_rewind`; the bridge owns the minimum provider
version that operation needs and reports it through the ordinary status.
With `checkUpdates: false` (the daemon sends it for startup compatibility
gates) the bridge probes only the local executable and version, without
registry, global-package, or doctor discovery: `latestVersion` and
`npmGlobalPackageVersion` are `null`, and `versionUnsupported` still
identifies a known unsupported local version. Omitting `checkUpdates` means
full discovery, as Settings and install/update actions use. When the daemon
gates a thread start or rewind on that status, it remembers a passing answer
for a few minutes (until it runs an install or update itself, or the shell
environment changes). It never remembers `versionUnsupported: true`, nor
`installed: false` from a bridge that reports a `minimumSupportedVersion`.
When the user acts, `provider/installation/run` rechecks the state and
returns either `available: false` or a typed executable/argument plan with a
post-run verification rule. The host daemon—not the bridge, server, or
browser—chooses the environment and working directory, serializes
installations, supervises the process, streams output, and asks the bridge
for fresh status to verify success.

Full discovery starts several npm and CLI processes per provider and takes
seconds, so the server caches each provider's status per machine for
`GET /hosts/:id/provider-clis/status`. For 30 seconds the cached status is
served as is. After that, a request still gets the cached status while the
server probes again in the background; when the new status differs, the
server sends a `provider-cli-status-changed` host change so open clients
refetch. A failed refresh keeps the previous status. Machine reconnects keep
the cache. When an active, non-ephemeral machine connects, the server probes
in the background the providers that have no cached status yet, so the first
read after a server restart is already cached; a reconnect with every status
cached sends no probe. An install or update through bb drops the machine's cached
statuses before and after it runs, so the next read waits for a fresh probe.
`?refresh=true` (`hosts.providerCliStatus({ refresh: true })`) always waits
for a fresh probe; Settings → Updates uses it when it checks for updates, as
do `bb machine provider-cli status` and `bb updates`.

Every handshake capability gates a request method, which is why the set holds
no compaction fact: there is no compact request method. Compaction is a
standalone builtin `/compact` prompt travelling the normal turn pipeline,
which each bridge maps to its provider's compaction command, and the
affordance is gated solely by the declaration's `supportsManualCompaction`.

## The timeline lane: `thread/delta`

Everything timeline-bound rides one notification: `thread/delta
{ threadId, deltas }`. A delta is a parsed _semantic_ unit — `turn.open`,
`turn.boundary`, `input.accepted`, `item.open`/`item.close` with a full item
shape, streamed text (`item.textDelta`/`item.textClose`), `usage`,
`contextWindow`, errors/warnings, `unhandled` diagnostics, session lifecycle
(`session.reset`, `session.ended`) — never a raw provider event and never a
finished `ThreadEvent`. The schemas in
`@bb/provider-bridge-protocol/src/thread-delta.ts` are the source of truth
for the grammar.

The runtime's **delta assembler** (one per bridge adapter) consumes the
deltas and owns every timeline invariant:

- **Id minting.** Turn and item ids are assembler-minted (reset per
  `session.reset`). Deltas carry provider-native join keys (tool-call ids,
  stream keys, parent refs, optional provider turn ids) and the assembler
  holds the bidirectional provider↔bb maps — both for scoping incoming
  deltas and for reverse-mapping bb ids on the command plane
  (`turn/steer.expectedTurnId`, `thread/stop.activeTurnId`). Bridges
  send `interaction/request` and `item/tool/call` with the ids they put
  on deltas: when the request names its `threadId`, the runtime maps its
  `turnId`, approval subject `itemId`, and tool `callId` to the bb ids
  minted for them, and passes through any id the assembler has not seen. An
  `interaction/request` carries an approval, a user question, or a
  plugin-defined request (`"<pluginId>/<name>"`); the resolution pairs with
  the payload kind ([provider-plugin-api.md](provider-plugin-api.md) §4).
- **Withdrawn requests.** A bridge that stops waiting on an
  `interaction/request` or `item/tool/call` it sent (the provider answered
  or cancelled it, it timed out, or the session ended) sends
  `notifications/cancelled { requestId }` with that request's JSON-RPC id.
  The runtime then never answers it: a withdrawn tool call is aborted, and a
  withdrawn interaction is closed on the server as interrupted, so its card
  no longer holds back the thread's next message.
- **Turn lifecycle.** Only `turn.open`, a claiming `turn.boundary`
  (`claimIfIdle`), and accepted-input lifecycle settlement ever open a
  turn; item/stream deltas never do. Accepted input queues until a turn
  opens and drains into it.
- **Held turns.** A bridge that keeps a logical turn open after the
  provider's main run ended (Claude Code holds it while background agents
  or workflows run) sends `turn.mainRun { state: "idle" }`, and
  `turn.mainRun { state: "running" }` when the main run starts again. The
  assembler records it as `turn/mainRun/updated` on the open turn. The
  thread stays active, but the server delivers `queue-if-active` messages
  into the held turn as steers instead of queueing them until the turn
  completes.
- **Item lifecycle.** Delta-first streams get a synthesized `item/started`;
  `item.close` always carries the full terminal item shape and is applied
  uniformly (paired close, reclassifying dual-settle, or bare
  close-without-open); repeated closes for a settled provider-identified
  key are deduped and an explicit reopen reuses the same bb id. A failed
  `fileChange` close keeps its non-blank `resultText` as the item's
  `error`, which the timeline shows before any proposed diff.
- **Accumulation.** Streamed text, cumulative output snapshots (diffed into
  deltas/resets), and progress-event throttling.
- **One streaming dialect.** Every text stream is an item keyed like every
  other item: by the provider's own item id when it names its message items
  (codex), or by a bridge-chosen `key.channel` (`assistant`, `thinking-2`)
  plus `key.parentRef` for anonymous streams (claude, pi, acp).
  `item.textDelta { key, channel: agentMessage | reasoningText |
  reasoningSummary | plan, text }` synthesizes the channel's `item/started`
  on first sight and accumulates; `item.textClose { key, channel, text? }`
  settles with the provider-final `text` or, absent that, the accumulated
  stream (a whitespace-only stream completes nothing), and releases the
  key. A tool `item.open` releases the anonymous assistant stream in its
  scope so later text mints a fresh item; provider-named items keep their
  own lifecycle and may settle through `item.close` with the full terminal
  shape like any item. `session.ended` settles a streamed item with the
  text it received.
- **One usage dialect.** `usage { total, last, modelContextWindow }` is
  forwarded verbatim as `thread/tokenUsage/updated`: a provider with exact
  cumulative totals (codex) sends both as reported, and a provider that
  reports per turn (claude, pi) sums `last` into `total` itself
  (`addTokenUsage` in the bridge kit), resetting where it sends
  `session.reset`. The breakdown keeps each provider's own semantics:
  `inputTokens` excludes cache reads/writes for Claude and Pi and includes
  them for Codex; `cachedInputTokens` is read + write for Claude/Pi and the
  reported cached count for Codex; reasoning tokens are not an extra amount
  to add to output. `cacheReadInputTokens` and `cacheWriteInputTokens`
  carry finite nonnegative reported counts: omission means unreported,
  explicit zero means reported zero, and `addTokenUsage` sums each field
  independently, leaving it absent until first reported. Do not infer missing
  counts as zero or treat cached totals as billable cache reads; these counts
  change neither the context meter nor provider-reported usage windows.
  `usage` may also carry `promptCacheTtlMs`, how long the provider keeps the
  session's prompt cache after a request. A cache hit refreshes entries at
  the TTL they were written with, so a bridge reports the TTL of its latest
  observed cache write and repeats it on later `usage` deltas, resetting
  where it sends `session.reset`; omit it until the provider reports one.
  Claude derives it from `cache_creation` (any 1h write ⇒ 1h, else 5m) and
  Pi from `cacheWrite1h`, which only its Anthropic and Bedrock APIs report;
  Codex and ACP agents report no retention and omit it.
- **Context meter.** The context meter is always the separate `contextWindow`
  delta, which may name a vouched `providerTurnId` (codex sends one beside
  each `usage`). It may carry the session's cumulative `cost`
  (`{ amount, currency }`); only the latest is kept, so a bridge that reports
  cost repeats the current total on every `contextWindow` delta (the ACP
  bridge does, from `usage_update.cost`). It may carry an optional `snapshot` (`ContextSnapshot`,
  validated by `contextSnapshotSchema`): capture time, provider session/turn
  identity, model, token totals, compaction threshold, estimate status, and
  categories. Each `ContextCategory` has a provider-defined id and label,
  token counts, entries, and an accounting kind (`used`, `free`, `reserved`,
  or `deferred`); each `ContextEntry` has an id, label, and token count
  already included in its parent category, and entries may describe only
  part of the category total.
- **Streamed-text batching.** Coalescing is assembler policy, not bridge
  policy: within a per-stream flush window (`textDeltaFlushMs`, 50 ms
  default, 0 disables) consecutive streamed-text events concatenate into one
  event. The window opens at a stream's first buffered delta, so the first
  delta never ships alone, and flushes once elapsed on the thread's next
  traffic, on stream close or a session boundary, or on a trailing timer that
  hands the events to `onDeferredEvents` (no callback, no timer). Every
  non-batchable event is an ordering barrier, so coalescing never reorders
  text relative to item opens/closes, turn events, errors, or other streams.
  The host daemon posts events on a tick of the same length. Bridges forward
  text as it arrives.
- **Settlement.** `session.ended` and settling errors close open turns and
  items with the right statuses.

### Grammar v3

The current grammar (`grammarVersions: [3, 3]`) includes:

- **Core item shapes** `fileRead`, `search` (`mode: content | path | list`),
  `imageGeneration` (`prompt`, `path`, optional retained `result`, `error`,
  and `transparentBackground`), `delegation` (`childRef`, `label`,
  `background`, `summary?`; one shape for codex `spawnAgent`/`wait`, the
  Claude `Agent` tool, and backgrounded agents), and `planSteps` (a
  structured plan snapshot as an item).
- **`presentation`** on `item.open` and `item.close`, the one place it
  travels (shape and glyph rules in
  [provider-plugin-api.md](provider-plugin-api.md) §3; `detail` ≤ 280
  chars). The assembler persists it on the canonical item (the close's value
  wins, the open's survives when the close carries none), so the row renders
  after the plugin is gone. Optional for core shapes, required when the shape
  is `extension`. Conformance rule `presentation/icon-namespaced-declared`
  checks the namespaced glyph form for bridges that opt in with an
  `icons: { pluginId, names }` fixture field; a `server: "bb"` tool row is
  exempt, its glyph being checked against the tool's own plugin.
- **bb-injected tools carry their presentation.** Every `dynamicTools[]`
  definition on `thread/start`, `thread/resume` and `thread/fork` may carry
  the `presentation` the server resolved for it (from the owning plugin's
  `presentation`, or a generic label and the plugin's glyph). A bridge stamps
  that presentation, beside `server: "bb"`, on the `item.open`/`item.close`
  of every call to the tool; a definition without one presents generically.
- **Extension kinds** `"<pluginId>/<name>"`: the `extension` item shape
  (opaque JSON `payload`; its lifecycle delta must carry a `presentation`)
  and the thread-scoped `extension.state` delta (latest snapshot wins per
  kind). Only the namespace is validated on the wire; the server validates
  payloads at ingest against the plugin's declared `extensionKinds` (64 KiB
  cap) and holds the kind to the emitter rule
  ([provider-plugin-api.md](provider-plugin-api.md) §3). A kind another
  plugin owns, an undeclared kind, or a schema miss is persisted as a
  `provider/unhandled` in the same batch slot, never dropped and never
  stored unvalidated.
- **bb thread state kinds** `"bb/<name>"`: `extension.state` kinds owned by
  bb, which any bridge may emit and the server validates against
  `packages/domain/src/thread-provider-state.ts`. `bb/provider-commands`
  carries `{ commands: [{ name, description, inputHint? }] }`, the slash
  commands the provider offers in the thread now (the composer's `/` menu,
  `bb thread commands`). `bb/session-options` carries `{ options }`, the
  per-session settings other than model and reasoning level, each a `select`
  (`value`, `values`) or a `boolean`, with an optional `category` such as
  `mode` (the model picker, `bb thread options`; `mode` shows in the composer
  footer). `bb/provider-model-catalog` carries
  `{ models, selectedOnlyModels }` using the `model/list` result shape. A
  bridge can publish the catalog its session just received, without another
  discovery request. The server accepts it only for the current provider
  thread identity, updates that provider's host/workspace catalog, and
  invalidates connected model pickers immediately. Latest snapshot wins:
  re-emit the whole list when it changes. The
  server alone writes `bb/session-option-selections` (choices the provider
  has not applied yet) and refuses it from a bridge.
- **`sessionOptions`** (`{ [optionId]: string | boolean }`) on `thread/start`
  and `turn/start`. Before the bridge publishes `bb/session-options` for the
  thread it carries every choice made at creation; afterwards only choices
  that differ from the last published value. The bridge applies each entry
  before the prompt, skips options or values it does not offer, and
  publishes the new snapshot, which clears the choice on the server, so an
  option the provider later changes itself is not forced back.
- **`provider/recovery`** is a bridge → runtime _notification_ beside
  `session/replaced`, not a delta: `{ threadId?, kind: sessionArchived |
  authRequired | restartRecommended | staleTurn | rateLimited, message,
  retryable }`. The runtime acts on the kind and never matches error text.
  See "Recovery hints" below for the actions and the carrier.

The assembler builds every core kind: `fileRead`, `search`,
`imageGeneration` and `planSteps` open pending and settle from the terminal
shape like `command`; an image generation's terminal `result` is preserved
for retained-output storage while its prompt and path remain timeline
metadata; a foreground `delegation` settles through the turn-scoped
`item/completed`, and a `background: true` delegation is thread-attached like
a background task — its `item.progress` snapshots and its `item.close` ride
the thread-scoped `item/delegation/progress` and `item/delegation/completed`
events, need no open turn, and survive turn settlement and `session.ended`.
An `extension` shape becomes the canonical `extension` item (opaque payload,
the delta's presentation); `extension.state` becomes the thread-scoped
`thread/extensionState/updated` event.

### Injected skills

`skills/configure { roots: [{ id, path, skills: [{ name, description }] }] }`
is one shape for every provider: `path` is an absolute skills directory, one
subdirectory per listed skill (`<path>/<name>/SKILL.md`). The bridge maps it
to its provider's own layout. The runtime sends it **only to a bridge whose
handshake declares `skills: { configure: true }`**, once per process, before
the first thread command; a bridge that declares nothing never receives it
and runs without injected skills, so a bridge that answers unknown methods
with `METHOD_NOT_FOUND` still starts threads. The runtime never probes.
Conformance rule `skills/configure-declared` pins both directions: declared →
the request must succeed; undeclared → the request must be refused.

When the injected skill catalog changes, the host daemon first offers the new
roots to the environment's running bridges. A bridge whose handshake also
declares `skills: { reconfigure: true }` receives another `skills/configure`
and must apply the new roots to every open session from its next turn,
without restarting the session or the processes it started (Codex sets the
app-server's extra skill roots). It answers with an error when it could not.
When every running bridge applies the change, the environment keeps its
runtime. Otherwise the daemon falls back to the previous behavior: an
environment with no tracked work (no live turn, open background task or
in-flight command) is replaced, so its sessions restart with the new catalog
on their next turn, and a busy one keeps its sessions on the old catalog while
new sessions use the new one. Leave `reconfigure` undeclared when your bridge
applies roots only to sessions it starts later.

### Contributed MCP servers

`thread/start`, `thread/resume` and `thread/fork` may carry
`mcpServers: [{ type: "http", name, url, headers }]`: HTTP MCP servers that
plugins added to this thread (`bb.agents.experimental_contributeMcpServers`).
`url` is absolute and reachable from the bridge's machine, `headers` is an
object of strings to send on every request, and `name` is 1 to 64 characters
of `[a-zA-Z0-9_-]`, unique within the list. The runtime sends the field
**only to a bridge whose handshake declares `mcpServers: { http: true }`**
and only when the list is not empty; a bridge that declares nothing never
sees it, and the thread runs without those servers. The field describes the
session being constructed: there is no way to change the servers of a running
session, and a bridge that keeps a session alive across `thread/resume`
decides by comparing the list whether to rebuild it.

A bridge hands the servers to its agent's own MCP client beside the servers
the agent already has, and skips, with a line on stderr, a server whose name
it reserves or that its agent cannot use. The first-party bridges:

- **Claude Code** adds each one to the SDK's `mcpServers` as
  `{ type: "http", url, headers }`. `allowedTools` is unchanged, so their
  tools go through the thread's permission mode. A live session is rebuilt on
  `thread/resume` when the list differs from the one it started with.
- **Codex** sets `mcp_servers.<name> = { url, http_headers, tool_timeout_sec: 900 }`
  in the thread's `config`, on start, resume and fork, and again when it
  rebuilds the session by itself.
- **ACP** adds `{ type: "http", name, url, headers: [{ name, value }] }` to
  the session's `mcpServers` when the agent's `mcpCapabilities.http` is
  true, ahead of the folder's `.mcp.json` servers, which lose a name both
  use. An agent without HTTP MCP gets the contributed server as a stdio
  command instead. The command runs the same bridge executable in
  `--mcp-http-proxy` mode. Its child environment supplies the resolved
  URL and headers, including credentials; they are not command-line
  arguments. JSON-RPC requests, responses and notifications are forwarded
  between stdio and Streamable HTTP. No plugin CLI is needed on the machine.

### Command catalog

`commands/list { cwd }` returns `{ commands: [{ name, description, inputHint? }] }`,
the same shape as the `bb/provider-commands` thread state: the slash commands
the provider offers in `cwd` before any thread runs there. The server merges
them into the project command catalog (the new-thread composer's `/` menu,
`bb project commands`), adding only names the native-root scan does not
already list. The runtime sends it **only to a bridge whose handshake declares
`commands: { list: true }`** and answers an empty list for any other bridge.
Answer from the provider's own report without starting a model turn, and
filter it with the same rules the bridge applies to `bb/provider-commands`, so
a thread's menu does not change when its first turn starts. Conformance rule
`commands/list-declared` pins both directions, as for `skills/configure`.

For a new thread without a project, the server sends `provider.list_commands`
with `cwd: null`. The host daemon probes from a dedicated empty
`provider-command-catalog` directory under its data directory. The bridge still
receives an absolute working directory, so global provider commands are available
before a personal folder exists. Selected projects use their folder path.

The server caches each answer per machine, provider, and working directory,
because a cold answer waits on a login-shell refresh and a bridge start. For
60 seconds the cached list is served as is. After that, a request still gets
the cached list while the server asks again in the background. When the new
answer differs, the server sends a `provider-commands-changed` host change so
open composers refetch. A failed refresh keeps the previous list. The
native-root scan and skill catalog are read on every request, so commands and
skills added or edited on disk appear right away.

### Recovery hints

A hint says what went wrong in the provider's own terms and what the runtime
may do about it. The `provider/error` delta beside it still carries the
user-visible row; the hint carries the action. The runtime keys on `kind`
only and never consults the provider id:

| `kind`               | Runtime action                                                                                                                                                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessionArchived`    | `thread/unarchive` the session, then retry the rejected request once (`retryable: true`).                                                                                                                                                                                                                                               |
| `authRequired`       | Reject the request with a typed `auth_required` error (no text match anywhere downstream) and forward the hint so the host can re-check provider health.                                                                                                                                                                                |
| `restartRecommended` | Stop the bridge process the thread runs on and resume the thread on a fresh one — right away when the thread is idle, otherwise before its next turn. The restart waits while another thread on the same process is mid-turn or holds open background work, and never re-resumes a sibling the host already resumed on the replacement. |
| `staleTurn`          | Drop the steer: the turn it targeted is gone, and the runtime reports the steer as stale instead of failing it.                                                                                                                                                                                                                         |
| `rateLimited`        | With `retryable: true` on a rejected request: retry on a short bounded ladder and surface the last failure. With `retryable: false` (a turn that already failed): forward only; the runtime never re-runs a user's turn on its own.                                                                                                     |

The action follows the hint whichever attempt it arrives on: a rung of the
rate-limit ladder or the retry after an unarchive that is rejected with
another kind gets that kind's action exactly as a first rejection would. The
one bound is the unarchive itself — a second `sessionArchived` on the retry is
reported, not unarchived again.

One payload, two carriers. **Rejecting a request? Put the hint in
`error.data.recovery`.** A hint that explains a rejected runtime request (a
resume against an archived session) rides that request's JSON-RPC error
response as `error.data.recovery { kind, message, retryable }`; the JSON-RPC
`id` is the correlation, and the payload names no thread because the request
already does. A handler throws `experimental_BridgeRecoveryError` and
`runBridgeRequest` writes the response, or it calls
`sendError(id, code, message, { recovery })` by hand; the ACP bridge answers
`model/list` and `thread/start` this way when the agent needs the user to sign
in (`kind: "authRequired"`). **No request to reject? Send
`provider/recovery`.** The notification is for unsolicited hints
only — a terminal 401 or 429 the provider raised mid-turn, an SDK auth
failure — and carries `threadId` for a session-scoped condition. That
`threadId` must name a thread the sending process hosts: a hint naming any
other thread is dropped (with a stderr line). Never send both for one event.
`data` is optional and additive; a response without it, or with a malformed
one, is a plain failure, and a request that times out or whose bridge exits
has no response and therefore no hint.

A launch that fails because the provider's own CLI is not installed is a
classification, not a recovery hint: the bridge rejects the request by passing
`MISSING_EXECUTABLE` (-32004) to `sendError` instead of the generic
`BRIDGE_ERROR`. The host daemon reports that rejection as `missing_executable`
without reading the message, so the picker can say the CLI is missing whatever
prose the bridge chose. A `BRIDGE_ERROR` is classified generically.

A request that times out waiting on the provider CLI or extension uses
`PROVIDER_TIMEOUT` (-32005) in the same way: the host daemon reports it as
`provider_timeout` without reading the message, and the server classifies the
door rejection as `connection-failed`.

A bridge that can heal itself does not ask the runtime to (the codex and
claude bridges rebuild a thread's provider child before the next turn after a
terminal account error), but it still emits `authRequired`/`rateLimited` so
the failure is typed.

## Identifiers

Three identifier families, three owners:

| Identifier                              | Minted by                   | Notes                                                                                                                                                                                                |
| --------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `threadId`                              | bb server                   | Opaque to the provider; echoed verbatim.                                                                                                                                                             |
| `providerThreadId`                      | the provider                | Its session handle (rollout id, session id). Returned on the `thread/start`/`thread/resume`/`thread/fork` result (required) and echoed by `thread/identity`; never used to scope bb events directly. |
| turn ids and item ids on `ThreadEvent`s | **the runtime's assembler** | Never the provider, never the bridge.                                                                                                                                                                |

A `providerThreadId` is a durable handle: bb persists it and sends it to a new
bridge process to resume the session after a restart. It must name exactly one
provider session among all of that provider's sessions on the host, so never
mint it from a per-process counter. bb refuses to resume a handle that another
thread announced first, or announced in the same millisecond.

A provider can inject arbitrary identifiers on its own wire, but the ids that
reach bb's persistence are always minted by bb-owned assembler code. Bridges
forward provider-native ids as vouched join keys on deltas; the assembler
translates in both directions, so a bridge does zero id translation —
including for a provider that mints its own turn ids (codex).

## Turn lifecycle

State machine per thread, owned by the runtime's assembler, fed by the
bridge's deltas:

```
accepted → dispatched → started → (completed | failed | interrupted)
```

The assembler constructs the events; the bridge owes the deltas that drive
it:

1. Every accepted `turn/start` or `turn/steer` reaches exactly one terminal
   state. Acceptance rides `input.accepted { clientRequestId }` — mandatory,
   so correlation is explicit and the runtime never guesses which user
   message opened a turn; the assembler queues it until a turn opens (or
   emits into the already-open turn for steers) and constructs
   `turn/input/accepted` itself. A bridge may emit `turn.open` together with
   acceptance as soon as the provider takes the prompt, before model output,
   so follow-up input can steer into that turn; a prompt the provider never
   took must not open a turn, and stopping after it was taken must settle the
   turn even if no output arrived. Settlement rides `turn.boundary
   { status }`; a boundary with `claimIfIdle: true` owns a turn only when
   accepted input is pending, so a provider-terminal fallback signal on an
   idle thread settles nothing. A prompt the provider handles without doing
   work (claude `/clear`) still produces a `turn.open` + `turn.boundary`
   pair, or the thread hangs. Conformance rule
   `turn/settles-without-activity` checks this for bridges that opt in with a
   `zeroWorkPromptInput` fixture prompt.
2. Item and stream deltas never open a turn. A turn-requiring delta that
   arrives with no turn open surfaces its `noTurnFallback` payload as a
   thread-scoped `provider/unhandled`, or is dropped when the bridge
   attached none.
3. A turn the user did not initiate (provider-internal activity such as
   auto-compaction) either becomes an explicit bridge-emitted `turn.open`
   with its own deltas or rides `provider/raw` / `unhandled` diagnostics.
   The ACP bridge opens one when an agent streams output, starts a tool
   call, or asks for permission with no prompt in flight, keeps it open
   while a tool call or permission request is unsettled, and settles it
   after five quiet seconds; a `turn/steer` during it runs as a prompt
   inside the same turn.
   Turn-scoping is vouched: only turn keys the bridge itself opened may
   scope a delta (`vouchedTurn`, keyed `providerTurnId`s) — a provider's
   own internal turn labels must never be forwarded as scoping.
4. The runtime backstops the bridge with a turn-start watchdog: an accepted
   turn with no `turn/started` within a bound becomes a visible
   `system/provider-turn-watchdog` event, not a silently hung thread.
5. `thread/stop` semantics follow its `intent`: `interrupt` settles the
   active turn as interrupted (the bridge emits the settling deltas —
   `turn.boundary { interrupted }` plus explicit closes for provider-owned
   open items); `release` detaches an idle session and must not fabricate an
   interruption. The bb turn ids these commands carry are reverse-mapped to
   the bridge's provider-native turn ids, so the bridge compares its own ids.
6. **After `thread/stop` the bridge holds nothing for the thread.** The
   runtime detaches the thread the moment the stop is answered, whichever
   the intent, so everything the bridge still owes for that thread — the
   interrupted turn's terminal boundary first of all — must be on the wire
   before the response, and any per-thread resource the bridge runs (a
   provider CLI child, an SDK session) is released before or with it. A
   provider that settles an interrupt asynchronously waits for it, bounded,
   and settles the turn itself on timeout; the session on disk stays
   resumable either way. Conformance rule
   `stop/interrupt-settles-before-result`. The runtime may send a
   best-effort `thread/stop { release }` for a session construction that
   timed out on its side, and sweeps a bridge's process group when the bridge
   dies unexpectedly.

## Item lifecycle

Assembler-owned invariants over the assembled timeline:

1. **Every item's first event is `item/started`.** The assembler synthesizes
   the opening event for delta-first text streams (`item.textDelta`), so a
   bridge streams without bookkeeping. Output deltas (`item.outputDelta`)
   never synthesize — a command item without its command would be worse than
   the anomaly — but still register the key so a later open correlates.
2. `item.close` always carries the full terminal item shape. The assembler
   settles uniformly: a same-shaped open item settles under its minted id
   with the carried shape winning; a different-shaped open item is settled
   first and the terminal shape follows under the same id (mid-flight
   reclassification); close-without-open builds the bare completed item.
3. Item ids are unique across the life of a thread, including resumes: the
   assembler's maps survive within a session and `session.reset` (mandatory
   at every provider session construction) starts a fresh provider id space
   so reused provider-native ids mint fresh bb ids.
4. Completion follows content from the bridge's perspective: if the provider
   emits completion before the content it refers to (codex `item.close`
   before the stdout record), the bridge holds the close delta and flushes
   in order. Output may be delayed, never lost.

## Host-side enforcement

The conformance kit only covers bridges someone ran it against, so the host
also applies the grammar live at its event intake: a streaming event for an
item no `item/started` opened, a second settlement of an item, a duplicate
`turn/started` or `turn/completed`, and a `turn/completed` for a turn that
never started are dropped before any runtime state changes, each with a
warning naming the rule. An item that settles without opening is kept rather
than dropped — it carries the whole item, so refusing it would lose real
content.

## Sessions

1. `thread/start`, `thread/resume`, and `thread/fork` return
   `{providerThreadId, sessionRestorable?}`. The per-session
   `sessionRestorable` refines the handshake default and is re-reported by a
   replacement session — a stale `true` lets the idle sweep release a
   session that cannot come back.
2. **Session replacement is never silent.** Whenever the bridge tears down
   and rebuilds a live provider session — an option it cannot apply in
   place, a resume fallback, internal recovery — it first emits any
   settlement deltas for in-flight work, then `session/replaced` with a
   human-readable reason and `contextLost` when provider-side context did
   not survive.
3. Execution options ride every command. The bridge reconciles them
   internally; the runtime never diffs. Instructions are frozen for the life
   of a session and apply at the next construction. A bridge whose provider
   restores its own conversation does not send them again: the ACP bridge
   skips them after a successful `session/resume` or `session/load`, because
   the agent already holds them, and sends them when it had to fall back to
   a fresh agent session. `thread/resume` carries `providerThreadPrompted`:
   `false` when bb has recorded no accepted input on that provider session,
   so a session that was started but never prompted still has no
   instructions. The ACP bridge then sends them with the first prompt
   unless they went in as the agent's system prompt. An absent value comes
   from a runtime that predates the field and is treated as `true`.
4. Fork: absent `sourceProviderCheckpointId` means fork at the tip. A
   `fork: "tip"` bridge rejects checkpoint forks with
   `FORK_CHECKPOINT_UNSUPPORTED` rather than cloning history the bb timeline
   does not show.
5. Open work is what the timeline says it is. A `backgroundTask` item and a
   `delegation` item that are still pending are live provider work, and the
   runtime will not reap the session while one is open. Model a native
   sub-agent as a `delegation` (codex does), re-open it when the agent works
   again, and settle it — as failed — when your provider child dies, or the
   runtime keeps refusing to reap a thread that no longer exists on your
   side. There is no side channel for this. When the bridge process itself
   exits, or the runtime shuts down, the runtime settles every
   `backgroundTask` still pending on the bridge's threads as `interrupted`
   with `taskStatus: "stopped"`; a bridge that outlives its provider child
   still settles that child's work itself.
6. A pending `backgroundTask` the provider can stop on its own carries
   `stoppable: true`. The runtime then may send
   `thread/backgroundTask/stop {threadId, providerThreadId, familyId}` for
   it, and for no other item, so the flag is the capability; there is no
   handshake field. The bridge answers once the provider accepted the stop
   and settles the item through its normal notification (`taskStatus:
   "stopped"`); the request does not settle it. Omit the flag when the
   provider has no per-task stop, and core hides the Stop control.
7. A bridge that advertises `mcpSignIn` runs MCP OAuth sign-in for a server
   it reported with `provider.warning` `mcpSignIn: {server, scope?, bbSignIn?}`.
   Set `bbSignIn: true` only when this session's provider can run the flow
   end to end: correlate the outcome with the attempt, target the scope, and
   report a live connected state. Without it, core shows the notice and its
   details, with no Sign in control. Set `scope` only when the provider
   registers the same server name in more than one scope (Codex's
   `environmentId`); omit it for the default registration.
   `thread/mcpSignIn/start {threadId, providerThreadId, server, scope}` starts the
   provider's own flow and answers `{authorizationUrl}`, or
   `{authorizationUrl: null}` when the server is already signed in. The
   provider keeps its tokens; the redirect goes to the provider's loopback
   listener on the bridge's machine.
   `thread/mcpSignIn/complete {threadId, providerThreadId, server, scope,
   callbackUrl?}` answers `{signedIn}`. `scope` is the notice's scope or null; a
   bridge refuses a non-null scope it can't target or the provider doesn't
   list. With `callbackUrl` (the address a
   browser on another device ended on), the bridge validates it against the
   started sign-in's redirect URI and state, loopback only, and delivers it.
   Without it, the bridge only reports whether a sign-in finished, as when the
   browser ran on the bridge's machine. Refusals are JSON-RPC errors whose
   message the user sees; `-32602` means the address does not belong to this
   sign-in. A bridge that can't learn the provider's outcome bounds the wait and
   answers a status check with an error once it gives up, after checking the
   provider's state once more. Never log or persist `callbackUrl`. The bridge
   recorder decides by method, not by content: it records every
   `thread/mcpSignIn/*` request and reply, Codex's `mcpServer/oauth/login`
   and its reply and `mcpServer/oauthLogin/completed`, and Claude Code's
   `mcp_authenticate` and `mcp_oauth_callback_url` control requests and
   replies as a stub of the method or subtype, the id, ok or error, and a
   numeric error code; a reply's stub names the request it answers. The payload is never recorded. Other lines are
   recorded as sent.

## Ordering guarantees

Producers guarantee:

- `thread/identity` for a session precedes any `thread/delta` for it.
- Within a turn, deltas are emitted in presentation order (the assembler
  preserves it in the assembled events); across turns, turn boundaries are
  strict.
- Settlement deltas precede the `session/replaced` that made them
  necessary.

Consumers must NOT assume:

- That a request's response arrives before notifications caused by the
  request (`turn/started` may precede the `turn/start` response).
- Anything about `provider/raw` — it is droppable at any pressure point and
  carries no ids the runtime treats as bb identifiers.

## Parsing discipline

Lenient at the edges, strict at the core. Wire schemas tolerate unknown
fields (forward skew between plugin and daemon versions is normal). One
malformed entry degrades to one missing entry — a bad model in `model/list`
drops that model, not the listing; a malformed notification is logged and
dropped without poisoning the stream. But a `thread/delta` payload must be
a valid delta: what it assembles into enters bb's persistence, so the core
stays strict.

## Child processes

Bridges may spawn provider processes underneath themselves (the codex bridge
supervises per-thread app-server children); process topology is
bridge-internal and invisible to the runtime. Bridges that spawn children
finalize on `close`, not `exit`, with a bounded grace, verify currency in
stream callbacks, and never let a descendant holding an inherited pipe inject
into a fresh session. The bridge's own environment is constructed by the
runtime from an allowlist. Every provider CLI a bridge starts (session
children, model listing, health and installation probes) gets
`buildProviderCliEnv(envVars)` from the bridge kit: the bridge's environment
without bridge-only runtime variables (`ELECTRON_RUN_AS_NODE`,
`BB_PROVIDER_BRIDGE_RECORD_DIR`), plus the request's `envVars`. Launch
settings such as an executable override are read from that same env, so a
plugin-contributed value changes the CLI that runs, not just the variable its
shell sees. The sessionless `model/list`, `commands/list`, `provider/health`,
and `provider/installation/*` requests carry a required `envVars`: the provider
env plugins contribute for that host, resolved with no thread or project.
`provider/usage` carries none and probes with the bridge's own environment, so
it reports the machine's own sign-in rather than a routed account's. The contract test `contract-tests/provider-cli-env.test.ts` runs this
rule against every first-party bridge.

## Record mode

Set `BB_PROVIDER_BRIDGE_RECORD_DIR` to a directory in the host daemon's
environment and every bridge process tees the lines that cross its two
boundaries into NDJSON files. The bootstrap records the runtime wire for
every bridge, first- or third-party. A bridge that spawns its provider child
records the provider wire by calling
`experimental_recordProviderChildIo(child, { threadId })` right after
`spawn()`; the call is a no-op when record mode is off. A bridge whose
provider pipe belongs to an SDK checks
`experimental_isProviderBridgeRecording()` and takes the spawn over (the
Claude bridge does this through the Agent SDK's `spawnClaudeCodeProcess`
seam). Extra provider channels may be recorded on the same two provider
lanes, each message wrapped as `{ "bbChannel": <message> }`, so a replay can
route it back (the pi bridge does this for its extension fds).

Layout: `<dir>/<providerId>/<threadId>/<direction>.ndjson`, with `_process`
in place of `<threadId>` for lines that belong to no thread (`initialize`,
`model/list`, provider health, and the children those spawn). The four
directions are `runtime→bridge`, `bridge→runtime`, `provider→bridge`, and
`bridge→provider`. One entry per line: `{ "ts", "run", "seq", "dir", "line" }`.
`seq` is one counter across every lane of the process and `run` identifies
the process, so the files of a thread merge back into their exact order even
across a bridge restart. Responses, which carry only an id, land in the scope
of the request they answer. Nothing buffers: each line is appended as it
crosses. Provider children never inherit the variable, so a recorded provider
never records itself.

Recordings are the input of the replay and parity kit published in
`@get-bb/plugin-sdk/provider-bridge/testing` (how a plugin uses it: the
authoring skill's providers.md, "Testing a bridge"). In this repository,
redacted first-party recordings live under
`packages/provider-bridge-protocol/recordings`, one `<provider>/<cell>`
directory per live-QA matrix cell with a `manifest.json`;
`scripts/provider-recordings/redact.mjs` and `package-cells.mjs` produce them
and raw recordings stay out of git. `recordings/row-counts.json` pins each
cell's event, row, `provider/unhandled`, and grammar-drop counts;
`parity.self.test.ts` checks the pins and replays every cell through the
current bridge on each commit, and `UPDATE_PARITY_ROW_COUNTS=1` rewrites the
pins deliberately. `pnpm parity` compares two checkouts; differences a migration PR
intends go in `recordings/parity-allowlist.json` with the PR and reason, and
an entry that masks nothing fails the run. A recording is never rewritten:
when a bridge change alters its output,
`pnpm --filter @bb/provider-parity rerecord [--plan-with <checkout>]` writes
`bridge→runtime.current.ndjson` beside the recorded lane, and the self-suite
compares against that file when it exists. `pnpm parity --dump-dir <dir>`
writes both legs' normalized event and row lists per cell.

The conformance kit runs the same recordings as its recorded-traffic
scenario set: `checkRecordedCellReplay` checks a bridge's replay results and reports
`recorded/<cell>/{replays, events-schema-valid, grammar, turn-lifecycle,
not-empty}` per cell. The pi, Claude Code, and Codex plugins' tests use only
public dependencies, so `packages/provider-parity` replays their committed
cells instead. Its self-suite applies the recorded conformance checks to the
same replay used for event and timeline parity, so each cell launches its
bridge only once.

Scenario recordings live apart from the matrix cells, under
`recordings/scenarios/<provider>/<cell>`, and are checked only against rules
that hold for every bridge, never against a snapshot of the recorded output,
so a legitimate bridge change does not need a re-recording.
`packages/provider-parity/src/scenarios.self.test.ts` replays each one
through the current bridge with `replayScenarioCell`, which puts
`provider-probe-child.mjs` between the bridge and the replay child to log the
argv, environment and stdin each provider process received, and to kill the
provider where the recorded one died (`providerExit` in the manifest).
`checkRecordedScenarioReplay` then reports `scenario/<cell>/<rule>`:

- `settings-follow-up`: a model, reasoning level, env var or permission mode
  changed with a follow-up turn reaches the provider before it receives that
  prompt.
- `settings-steer`: a permission mode changed with a steer reaches the
  provider before it receives the steer. A model, reasoning level or env var
  changed with a steer is deliberately not required to apply mid-turn (a
  bridge may apply it, as ACP does, or leave it for the next turn).
- Permission is read from the
  provider's own vocabulary for Codex and Claude Code. ACP bridges enforce it
  themselves, so for ACP agents the rule checks that every command the agent
  ran or asked to run after the change to a stricter mode went through the
  user's approval.
- every cell: each message is accepted exactly once, every turn carries the
  message that started it, every turn settles, and a steer whose turn already
  ended is rejected as stale.
- `steer-race`: a steer sent as its turn ends.
- `provider-exit`: after the provider process dies mid-command, the next
  message runs in a replacement process that resumes the same conversation,
  or the bridge announces lost context.

When a bridge no longer talks to the provider the way the recording did (the
replay stalls, or the replay child skips or runs out of recorded lines), the
rules that depend on replayed provider output (accepted once, turns carry
input, every turn settles) are reported as skipped with a re-record note
instead of failing; rules about what the bridge itself sent or answered are
still judged. A rule a bridge breaks on main is listed in
`recordings/scenarios/known-gaps.json` with its reason. The suite fails on a
new failure and on a listed gap that passes, so a fix removes its entry.

To re-record a scenario cell (the suite prints `<provider>/<cell> needs
re-recording` when a replay drifts), sign in to the provider CLI and run, once
per cell:

```sh
node scripts/provider-recordings/record-scenario-cell.mjs \
  --provider codex --cell steer-race --raw ~/.bb/provider-recordings/scenarios \
  [--models <first>,<second>]
node scripts/provider-recordings/package-scenario-cells.mjs \
  --raw ~/.bb/provider-recordings/scenarios \
  --versions '{"codex":"codex-cli 0.169.0"}'
```

The first drives the real runtime and this checkout's bridge against the real
CLI (`packages/agent-runtime/src/integration.record-scenario-cells.test.ts`,
which runs only when invoked this way). `--models` picks the two models the
settings cells switch between; it defaults to the provider's default and its
next listed model. The second redacts the raw recordings through
`package-cells.mjs`, applies the normalizations each manifest notes, marks
where the provider died in `provider-exit`, and replaces those cells under
`recordings/scenarios`. Check that the new cell keeps every rule, and update
`known-gaps.json` if the bridge's behaviour changed.

The recorder keeps each CLI's own config and state out of the user's real
directories (`scripts/provider-recordings/isolate-agent-state.mjs`). Codex runs
with `CODEX_HOME`, Pi with `PI_CODING_AGENT_DIR`, Grok Build with
`GROK_HOME`, and OpenCode with all four `XDG_*`
directories pointed at a temporary directory seeded with copies of the files
the CLI needs to sign in and pick models (OpenCode also gets its own service
port and a copy of its active credentials); a refreshed `auth.json` is copied
back. Claude Code keeps its sign-in in the macOS keychain under its config
directory, so it cannot be moved: the recorder instead deletes the directories
the run created under `~/.claude` (the run folder's `projects` entry and that
session's `session-env`, `file-history`, `todos` and `debug` entries). It never
rewrites `~/.claude.json`, which other Claude Code sessions write concurrently,
so the run folder's project key stays there; it is harmless.
