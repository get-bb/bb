# Backend SDK

### bb.sdk

The full bb SDK bound to this server over loopback — threads, projects,
providers, etc. **Bind-gated**: reading `bb.sdk` before the host binds it
throws. The real server binds it before loading plugins, so it is available
from the moment factories run there — but isolated harnesses may not, so
prefer using it from handlers, services, timers, and event handlers for
portability.

`bb.sdk.projects.list()` preserves the ordinary-project-only default. Plugins
that need the singleton personal project use
`bb.sdk.projects.list({ includePersonal: true })`.

**Area map.** Every area below is reachable from `bb.sdk`. This lists the
methods, not their arguments — read the bundled `bb-plugin-sdk.d.ts` for exact
signatures (see "Looking up the exact API" in distribution.md).

- `threads`: `list` `listRunning` `count` `get` `search` `spawn` `fork`
  `send` `retry` `message` `editMessage` `resolveMentions` `update` `delete`
  `stop` `compact` `clearContext` `wait` `open` `output` `timeline` `context`
  `conversationOutline` `promptHistory` `archive` `archiveAll` `unarchive`
  `pin` `unpin` `reorderPinned` `markRead` `markUnread` `childSummary`
  `paneAction` `timelineTurnSummaryDetails` `storageFiles` `storageLocation`
  `storagePaths` `cancelPlan` `clearGoal` `defaultExecutionOptions`
  `restoreEnvironment` `getPluginMetadata` `updatePluginMetadata`
  `experimental_listPluginMetadata` `experimental_listAncestors`
  `experimental_listDescendants` `experimental_listCascade`
  `experimental_regenerateTitle` `experimental_headState`; sub-areas `events` (`list` `wait`),
  `interactions` (`get` `list` `cancel` `resolve` `respond`), `queue`
  (`list`), `queuedMessages` (`create` `list` `update` `delete` `send`
  `reorder` `setGroupBoundary` `experimental_holdForEdit`
  `experimental_releaseEditHold`; `update` takes any of `input`, `sendAt`,
  `model`, `reasoningLevel`, `permissionMode`, `serviceTier`),
  `tabs` (`get` `update`), `experimental_backgroundTasks` (`list` `stop`)
- `threadSections`: `list` `create` `update` `delete`
- `projects`: `list` `get` `create` `update` `delete` `reorder` `paths`
  `files` `fileContent` `branches` `commands` `defaultExecutionOptions`
  `newThreadExecution` `promptHistory` `sidebarBootstrap` `machineEnvironment`
  `replaceMachineEnvironment` `setMachineEnvironmentVariable`
  `deleteMachineEnvironmentVariable`; sub-areas `attachments` (`upload` `read`
  `copy`), `sources` (`add` `update` `delete`)
- `experimental_promptHistory`: `list`
- `environments`: `list` `listProviders` `get` `update` `delete` `paths`
  `commit` `archiveThreads` `experimental_cleanup`
- `hosts`: `list` `get` `update` `delete` `directory` `pathsExist`
  `pickFolder` `cloneDefaultPath` `providerCliStatus` `installProviderCli`
  `experimental_startProviderCliInstall` `retryUpdate`
  `experimental_listProviders` `experimental_create`
  `experimental_getEnrollmentCommand` `experimental_reconnect`
  `experimental_suspend` `experimental_resume` `experimental_retryCleanup`
  `experimental_reconcile` `experimental_deleteOldServerCopy`
  `experimental_discoverRepos`; sub-area `experimental_providerCliInstallJobs`
  (`list` `get` `wait`), and the
  deprecated `createJoinCode` (machine creation and suspension are in
  backend-machines.md)
- `files`: `read` `write` `list` `listPaths` `mkdir` `move` `remove`
  `createPreview`
- `terminals`: `list` `create` `get` `input` `output` `resize` `rename`
  `restart` `close`
- `providers`: `list` `models` `catalog` `setEnabled`
- `skills`: `list` `listFiles` `getContent` `update` `remove`; sub-area
  `registry` (`search` `entries` `get` `detail` `install` `repositoryStars`)
- `plugins`: `list` `install` `remove` `enable` `disable` `reload` `token`
  `callRpc` `getSource` `getSettings` `updateSettings` `checkUpdates`
  `listUpdateResults` `applyUpdate` `experimental_startUpdate`
  `experimental_discoverRpc` `experimental_getSafeMode`
  `experimental_setSafeMode` `experimental_pruneCache`; sub-areas `catalog`
  (`search` `status` `installPlan` `install`), `marketplaces` (`add` `list`
  `refresh` `remove`), `experimental_updateJobs` (`list` `get`)
- `theme`: `get` `catalog` `resolve` `set`
- `status`: `get`
- `system`: `version` `config` `reloadConfig` `attention` `usageLimits`
  `executionOptions` `providerStates` `transcribeVoice` `aiServices`
  `setAiServiceSelection` `testAiService` `updateGeneralSettings`
  `updateKeyboardSettings` `updateExperiments` `cliSkillsStatus`
  `installCliSkills` `machineEnvironment` `replaceMachineEnvironment`
  `setMachineEnvironmentVariable` `deleteMachineEnvironmentVariable`
  `mobileAppDownloads` `mobileAppReleases` `appUpdate` `applyAppUpdate`
  `acknowledgeAppUpdate` `experimental_cliCommand`
  `experimental_installCliCommand` `experimental_removeCliCommand`
  `experimental_recordTelemetryEvent`; sub-area `uiPreferences` (`list` `set` `reset`)
- `experimental_desktopBrowsers`: `listInstances` `listTabs` `createTab`
  `acquireControl` `openConnection` `releaseControl` `revealTab` `closeTab`
  `captureTab` `listImportSources` `importCookies` `subscribe`
- `experimental_server`: `checkMove` `startMove` `moveStatus` `cancelMove`
  `export`
- `subscribe` — realtime entity-change subscriptions (below)
- `guide`: `render` (the `bb guide` text; local, no request)

Prefer your own `bb.settings` and `bb.storage` over `sdk.system` and
`sdk.plugins` for your plugin's own configuration. The `system` and `plugins`
areas write app-wide state that the user owns.

`threads.experimental_regenerateTitle({ threadId })` replaces a thread's title
with one the thread-title AI service writes from its first task message,
latest user messages, and the agent's latest replies, in the task's language:
the thread menu's Regenerate title action. The service may keep the current
title when it still fits. It rejects and keeps the title when no title service
is available or generation fails.

```ts
const thread = await bb.sdk.threads.spawn({
  projectId,
  environment: { type: "project-default" }, // server resolves the project's default environment
  prompt: "Work on this issue…", // prompt XOR input — exactly one
  title: "ENG-42: fix the flaky test",
  visibility: "hidden", // optional background worker; visible is the default
  pluginMetadata: { issueKey: "ENG-42", requestedBy: "automation" },
});
```

### Calling another plugin's RPC

`bb.sdk.plugins.callRpc({ pluginId, method, input, outputSchema })` calls
another plugin's `bb.rpc` handler. Each handler receives a context whose
`experimental_caller` is `{ kind: "plugin", pluginId }` for a call through a
loaded plugin's own `bb.sdk.plugins.callRpc`, verified with a per-load token
only the server holds, and `{ kind: "client" }` for everything else: the app,
CLI, agents, and bb. Tests set it with
`harness.callRpc(method, input, { experimental_caller })`.

```ts
const handlers = {
  handOver(input, { experimental_caller: caller }) {
    if (caller.kind !== "plugin" || caller.pluginId !== "connect") {
      throw new Error("only the connect plugin can call handOver");
    }
    return handOver(input);
  },
};
```

The context's `experimental_user` is `{ id }`, the bb user the call acts for:
the person behind a signed-in device, the person who started the calling
agent's thread, and otherwise this bb's owner. Calls from plugins and from bb
itself act for the owner. A personal bb has one user. Tests set it with
`harness.callRpc(method, input, { experimental_user })`; the default is
`{ id: "usr_fake_owner" }`.

The context's `experimental_actor` (SDK 0.6.256) says who made the call, an
`ExperimentalPluginActor`: `{ kind: "person", via: "app" | "cli" | "api" }`,
`{ kind: "agent", threadId, verified }` for a thread's agent (`verified` when
the `bb` CLI sent that thread's `BB_THREAD_TOKEN`, false when it only named
the thread with `BB_THREAD_ID`), `{ kind: "plugin", pluginId }` for a
plugin's `bb.sdk` (bb harness's `bb` tool included), or `{ kind: "bb" }` for
bb's own calls. Refuse a change that must come from the person when the actor
is not `person`; core cannot tell the person from a program that holds the
owner's credential and leaves out the thread headers on purpose. Tests set it
with `harness.callRpc(method, input, { experimental_actor })`; the default is
`{ kind: "person", via: "app" }`. A CLI command gets the same value as
`ctx.experimental_actor`.

The context's `experimental_signal` aborts when the caller stops waiting
(its HTTP request disconnects) or when this plugin generation is reloaded,
disabled or removed. Pass it to long work and stop when it aborts.
`bb.sdk.plugins.callRpc` gives up after 75 seconds, which disconnects the
request and aborts the handler's signal; build longer operations as a job the
caller polls.

### Thread plugin metadata

Each plugin can keep a JSON-object namespace on a thread. Seed your namespace
with `pluginMetadata` when spawning a thread or explicitly when forking one.
Forks never inherit metadata from their source.

```ts
const current = await bb.sdk.threads.getPluginMetadata({ threadId });
const updated = await bb.sdk.threads.updatePluginMetadata({
  threadId,
  set: { status: "reviewing", result: null },
  remove: ["requestedBy"],
});

const child = await bb.sdk.threads.fork({
  sourceThreadId: threadId,
  input: [{ type: "text", text: "Continue with the follow-up", mentions: [] }],
  pluginMetadata: { parentRun: "follow-up" },
});
```

`PluginBbSdk` is the plugin-bound SDK type. Its `getPluginMetadata`,
`updatePluginMetadata`, and `experimental_listPluginMetadata` calls default to
the current plugin's ID. Pass `pluginId`
explicitly to read or update another namespace. It must be a plugin ID:
lowercase letters, digits, and dashes. Namespace IDs are not ownership or
authorization boundaries.
Updates atomically shallow-set and remove top-level keys, preserve `null` as
data, ignore missing removals, and return the complete resulting object. Each
normalized namespace is limited to 256 KiB of UTF-8 JSON. Seeds and `set`
values must be plain JSON objects. The SDK rejects invalid input before sending
any request, including a seed or `set` that is over 256 KiB on its own; raw
HTTP clients get HTTP 400 for it. A patch whose merged namespace would exceed
the limit fails with HTTP 413 and leaves the namespace unchanged.
`threads.experimental_listPluginMetadata({ threadIds })` reads one namespace
for 1–200 threads in one request, archived and deleted threads included, and
omits threads without it.

### Thread trees

`bb.sdk.threads.experimental_listAncestors({ threadIds })` returns each thread's
ancestor ids from its parent up to the root, and
`bb.sdk.threads.experimental_listDescendants({ threadIds })` every thread below
it, children first (1–200 ids per call), leaving out archived and hidden ones
unless you pass `includeArchived` or `includeHidden`.
`bb.sdk.threads.experimental_listCascade({ threadIds, action })` returns, for
`action` `"archive"` or `"delete"`, the visible threads that archiving or
deleting each thread would also affect, following the same parent and
lifecycle-owner links the action does. Pair them with
`experimental_listPluginMetadata` to read a setting that a parent applies to its
subtree. `bb.events.on("experimental_thread.parentChanged", handler)` fires after
a thread moves to a new parent or loses its parent (a `threads.update` of
`parentThreadId`, or core releasing an archived thread's children) with `thread`
and `previousParentThreadId`. Threads below it move with it and get no event of
their own. Push notifications uses all three: a parent's level limits every
thread below it.

`bb.events.on("experimental_thread.read", handler)` fires with `thread` after a
thread becomes read: a client opened it or marked it read, or the user sent it
a turn. Marking a thread unread does not fire it, and a thread that was already
read can fire it again when a client re-marks it, so keep the handler cheap.

Every `bb.agents.configure` callback receives its plugin's current namespace as
a deep-frozen snapshot at top-level `context.pluginMetadata`, or `{}` when it
is absent. The snapshot is typed deep-readonly (`ReadonlyJsonValue` values),
and writing to it throws. Spawn and explicit-fork seeds are available during
the first configuration pass; updates appear during later passes and do not
restart or alter a running turn. Readonly values are not assignable where the
SDK expects `JsonValue` or `JsonObject`, such as a child thread's
`pluginMetadata` seed. Copy them with `JSON.parse(JSON.stringify(value))`
first.

Any API client, another plugin, or the thread's own agent can write any
namespace. Treat values as untrusted input. Validate their shape before using
them, but a well-formed value is not proof of who wrote it: only let metadata
enable tools that would be safe even if the thread's own agent had set the
value. When you put values into the instructions your plugin returns, quote or
escape them so they read as data, not as directions:

```ts
bb.agents.configure((context) => {
  const { issueKey } = context.pluginMetadata;
  const hasIssue =
    typeof issueKey === "string" && /^[A-Z]+-\d+$/u.test(issueKey);
  return {
    tools: hasIssue ? ["review-result"] : [],
    skills: [],
    ...(hasIssue
      ? { instructions: `Linked issue key (data): ${JSON.stringify(issueKey)}` }
      : {}),
  };
});
```

Metadata uses ordinary thread access rules. Do not store secrets in it or use
it for authorization. BB does not automatically add it to thread DTOs,
prompts, provider or host payloads, or model input.

`threads.spawn` takes `prompt` (a string) or `input` (structured prompt
inputs) — never both. `threads.spawn` and `threads.fork` auto-fill attribution:
`origin: "plugin"` unless you set another origin, and for that origin
`originPluginId` is always your id; the server rejects naming another plugin
by using yours instead. Seeding
`pluginMetadata` always attributes the new thread to your plugin, overriding an
explicit `origin` or `originPluginId`. Your `bb.events` handlers get no event
for a thread your `spawn` or `fork` may have created until that call returns;
held events then arrive in order. Store the returned id before your next
`await` and a turn that ends before the response still reaches your
`thread.idle` or `thread.failed` handler, with no re-read needed.
`bb.sdk.threads.send({
threadId, mode: "auto", input: [...] })` starts a turn on an idle thread or
queues/steers a running one.

Read and edit existing threads with the same area — you do not need a
sidebar panel or a spawned thread to reach them:

```ts
const threads = await bb.sdk.threads.list({ projectId, limit: 50 });
const thread = await bb.sdk.threads.get({ threadId });
const timeline = await bb.sdk.threads.timeline({ threadId });
await bb.sdk.threads.update({ threadId, title: "Fix the flaky test" });
```

`threads.list` filters on `projectId`, `environmentId`, `hostId`,
`parentThreadId`, `sourceThreadId`, `sectionId`, `originKind`,
`originPluginId`, `archived`, `unsectioned`, `hasParent`, and `includeHidden`,
and it returns one page of a required `limit`, so a caller that needs every
match pages with `offset` until a page comes back shorter than its `limit`
(`environments.list` pages the same way). `threadIds` (at most 200) narrows it to
those threads and leaves out unknown or deleted IDs, so it also answers which
of a set of threads still exist.
`threads.count` counts the matching threads in the database without listing
them, filtered by `status`, `hostId`, `providerId`, `projectId` and
`parentThreadId` (`"none"` for threads with no parent) and grouped with
`groupBy`. It leaves out archived threads unless `includeArchived` is true
and hidden threads unless `includeHidden` is true; deleted threads are never
counted.
`threads.update` writes `title`, `sectionId`, `parentThreadId`, `model`,
`reasoningLevel`, and `visibility`. Use `threads.timeline` (or
`threads.output` for the last assistant text) to read a thread's messages.
To read a thread's current to-dos, slash commands, session options, extension
states, plan prompt mode, model fallback, or context usage, use
`threads.experimental_headState({ threadId })`: it reads their latest stored
state without building a timeline window, so it stays cheap on threads with
long turns.
`threads.experimental_backgroundTasks.list({ threadId })` returns the
thread's running background commands and agents, each with its timeline
`itemId` and `stoppable`; `stop({ threadId, itemId })` stops one stoppable
task and leaves the thread and its other tasks running.
For raw history, `threads.events.list` defaults to ascending order and supports
exclusive `afterSeq` / `beforeSeq` cursors, `order: "asc" | "desc"`, and a
non-empty typed `types` array. Combine `order: "desc"` with `beforeSeq` to page
backward from the newest matching events without reading unrelated payloads.
A page holds at most 100 events: `limit` is a number or a decimal string from
1 to 100 (the default), and a larger value is refused rather than cut down.
The cursors take the `seq` of an event as it is; like every size, sequence
number and wait in the SDK, they may be a number or a decimal string.
`threads.timeline` pages backward with `beforeAnchorSeq` and `beforeAnchorId`
together, both taken unchanged from the previous page's
`timelinePage.olderCursor`; for the messages around one event sequence use
`threads.message`.
Its flags `includeNestedRows` and `deferContent` take `true` or `false`, as
does every flag in the SDK; the ones that travel in a URL query (these two,
`deferContent` of `threads.timelineTurnSummaryDetails`, `includeArchived`
and `includeHidden` of `threads.count`, and `includeFiles` and
`includeDirectories` of `threads.storagePaths`, `projects.paths` and
`environments.paths`) may also be the string `"true"` or `"false"`.

Use `visibility: "hidden"` for background workers. Hidden threads stay
out of sidebar organization and do not contribute unread/pending favicon
attention. They otherwise retain ordinary
list, search, prompt-history, section, lifecycle, parent-operation, direct-open,
and direct-ID behavior. A thread you spawn with a `parentThreadId` inherits the
parent's visibility when you omit `visibility`, and a hidden child still
reports its turns and blockers to its parent. This is an organization contract, not a security
boundary: plugins are full-trust server code.

Hidden worker threads need explicit runtime cleanup. Stop each hidden thread
promptly after its final result, including error paths. Stop releases an active,
idle, or stuck runtime and preserves the thread for a later resume. Archive
first when the worker no longer belongs in active lists. Use a `finally`
block so a plugin failure cannot retain the agent process:

```ts
async function review(projectId: string) {
  const worker = await bb.sdk.threads.spawn({
    projectId,
    environment: { type: "project-default" },
    prompt: "Review this change.",
    visibility: "hidden",
  });

  try {
    await bb.sdk.threads.wait({ threadId: worker.id, status: "idle" });
    return await bb.sdk.threads.output({ threadId: worker.id });
  } finally {
    await bb.sdk.threads.archive({ threadId: worker.id });
    await bb.sdk.threads.stop({ threadId: worker.id });
  }
}
```

SDK realtime observation stays separate from plugin lifecycle events:
`bb.sdk.subscribe({ event, callback, ...selector })` returns an unsubscribe
function. Do not use `bb.events.on` for SDK entity-change subscriptions.

`bb.sdk.terminals` is the canonical terminal area. `list` and `create` take an
explicit discriminated `scope`: `{ kind: "thread", threadId }`,
`{ kind: "environment", environmentId }`, or
`{ kind: "host_path", hostId, cwd }`. The host is always explicit; there is no
server-machine default. Existing-session operations are terminal-ID-only:
`get`, `input`, `resize`, `output`, `rename`, `restart`, and `close`.
`restart` closes the old session and creates a shell with the same scope, size,
and title; it returns a new terminal ID and does not replay the original command.

`bb.sdk.files` reads and writes files on a connected host (not just the
server machine — this is the right primitive when the user's files may live
on another host, and its `rootPath` confinement + compare-and-swap guard make
it the right save path even locally):

```ts
const file = await bb.sdk.files.read({ path: "/home/me/notes/todo.md" });
// → { content, contentEncoding, sha256, sizeBytes, modifiedAtMs?, ... }

const atHead = await bb.sdk.files.read({
  path: "/home/me/repo/src/app.ts",
  rootPath: "/home/me/repo",
  ref: "HEAD", // read the file at a git revision; requires rootPath
});

const saved = await bb.sdk.files.write({
  path: "/home/me/notes/todo.md",
  rootPath: "/home/me/notes", // optional: confine writes beneath this root
  content: "# Todo\n",
  expectedSha256: file.sha256, // CAS guard; omit for unconditional, null for create-only
  mode: 0o600, // optional POSIX mode for a newly created file; existing mode is preserved
});
if (saved.outcome === "conflict") {
  // File changed since the read (saved.currentSha256, null = deleted) —
  // re-read and merge instead of clobbering.
}
```

For `bb.sdk.files`, `hostId` is optional and defaults to the server machine:
`primaryHostId` from `bb.sdk.system.config()`, the server's local enrolled
host. It is `null` when that identity is not initialized or its host record is
missing or destroyed, and it never falls back to a remote machine. Other SDK
areas define their own routing rules.
`bb.sdk.files.list({ path, query?, limit? })` is a recursive fuzzy file
listing under a directory. Writes cap at 25 MB and return
`{ outcome: "written", sha256, sizeBytes }`.

Project prompt attachments use a separate server-managed byte surface. Upload
bytes available to the SDK caller with
`bb.sdk.projects.attachments.upload({ projectId, clientFile, filename?,
mimeType? })`; `clientFile` accepts `Uint8Array`, `ArrayBuffer`, `Blob`, or a
File-like value (bare bytes/Blob require `filename`). The SDK sends multipart
bytes and returns the stable uploaded-attachment DTO whose relative `path` can
be used in `localFile`/`localImage` prompt input. Read an existing attachment
with `bb.sdk.projects.attachments.read({ projectId, path })`. Uploads cap at
35 MB per file. There is no attachment list or per-attachment remove operation.

For filesystem-backed products that need a tree or mutations,
`bb.sdk.files.listPaths({ path, includeFiles, includeDirectories, ... })`
returns recursive relative paths with their kind. Both `list` and `listPaths`
include dot-prefixed entries unless `includeHidden: false` is passed, and skip
a default set of dependency and cache directory names (`node_modules`,
`.pnpm-store`, `.venv`, `venv`, `.turbo`, `.next`, `.cache`, `__pycache__`,
`.DS_Store`) and the root-relative `.claude/worktrees` subtree unless
`excludeNames` replaces that set. Each exclusion matches a basename at any
depth or an exact root-relative path with `/` separators. `.git` and symlinks are never listed.
`mkdir`, `move`, and `remove` apply the same optional `hostId` routing and
`rootPath` confinement as read/write. Mutations are not automatically retried;
`move` refuses to replace an existing destination, and `remove` requires
`recursive: true` for non-empty directories.

Project and environment file searches honor Git ignore rules, retaining
tracked and non-ignored untracked files, including hidden files. Generic
`files.list` and `files.listPaths` retain filesystem listing behavior so tools
can inspect ignored files. Non-Git folders use filesystem listings.

`bb.sdk.files.createPreview({ hostId?, rootPath, ttlMs? })` returns a temporary
path-shaped `baseUrl`. Append individually encoded relative path segments to
serve browser assets from that confined host root. This is the preferred
transport for plugin images and sandboxed HTML with sibling-relative assets;
preview URLs expire and never reveal the host id or absolute root.

Caller-gated RPC handlers can throw `new experimental_PluginRpcRefusal({
code: "forbidden", message: "Only the connect plugin can call this method" })`
from `@get-bb/plugin-sdk`. `bb.sdk.plugins.callRpc` rejects with a `BbHttpError`
whose `code` is `forbidden` and `status` is 403.

Every `bb.sdk` call rejects a non-2xx response with that error. Import it as
`experimental_BbHttpError` from `@get-bb/plugin-sdk` and narrow with
`error instanceof experimental_BbHttpError`, which also matches errors thrown
by the host's copy of the SDK; then read `status`, `code` (the server's error
code, such as `thread_not_found`, or null) and `body`. A `callRpc` to a plugin
that isn't installed or isn't running has `code` `plugin_not_found` or
`plugin_not_running`. See `backend-events.md` for the refusal codes, optional
validation issues and mutation rollback behavior.

### Thread files and the delete_finalize hook

`threads.experimental_export({ threadId })` returns the thread as a
self-contained `.jsonl.zst` file: its rows, every event and its attachments.
`threads.experimental_import({ file })` recreates a deleted thread in its
project, and refuses a thread that still exists.

A deleted thread stays in bb's database, hidden and unchanging, until core
finishes the delete by removing its rows.
`bb.experimental_hooks.on("thread.delete_finalize", handler)` runs before that
starts, so a plugin can keep a copy first:

```ts
bb.experimental_hooks.on("thread.delete_finalize", ({ threadId }) => {
  if (!wantsCopy(threadId) || hasCopy(threadId)) return { action: "proceed" };
  void bb.sdk.threads
    .experimental_export({ threadId })
    .then((file) => storeCopy(threadId, file));
  return { action: "wait" };
});
```

`wait` keeps the rows; core asks again about every 10 seconds and after every
restart, until every plugin answers `proceed`. Decide in milliseconds and
export in the background, as above. A throw, a timeout or any other answer
counts as `wait`. A disabled or uninstalled plugin is not asked, so its threads
are removed without a copy. Core removes nothing while plugins are still
loading and never asks again once the removal has started.
