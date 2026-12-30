# bb SDK: threads

53 methods of `threads`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.archive

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; archivedThreadIds: string[]; pendingArchive?: { deadline: number; notice: string; operationId: string; } | undefined; }`

## threads.archiveAll

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; archivedThreadIds: string[]; pendingArchive?: { deadline: number; notice: string; operationId: string; } | undefined; }`

## threads.cancelPlan

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.childSummary

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ nonDeletedChildCount: number; unarchivedDescendantCount: number; }`

## threads.clearContext

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.clearGoal

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.compact

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.context

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ usage: { usedTokens: number; modelContextWindow: number; estimated: boolean; snapshot?: { capturedAt: string; providerSessionId: string; providerTurnId: string | null; model: string; usedTokens: number; contextWindowTokens: number; autoCompactAtTokens: number | null; estimated: boolean; categorie…`

## threads.conversationOutline

`args`:

```ts
{
  role?: "assistant" | "user";
  threadId: string;
}
```

Returns: `{ items: { id: string; messageSeq: number; role: "user" | "assistant"; preview: string; attachmentSummary: { imageCount: number; fileCount: number; } | null; }[]; maxSeq: number; }`

## threads.count

How many threads match every filter given, counted in the database without listing them; `groupBy` adds a count per host, provider or project. Archived threads are counted only with `includeArchived: true` and hidden threads only with `includeHidden: true`; deleted threads never are. `parentThreadId: "none"` counts threads with no parent.

`args` (optional):

```ts
{
  groupBy?: "host" | "project" | "provider";
  hostId?: string;
  includeArchived?: boolean | "false" | "true";
  includeHidden?: boolean | "false" | "true";
  parentThreadId?: string;
  projectId?: string;
  providerId?: string;
  status?: "active" | "error" | "idle" | "pending" | "starting" | "stopping";
}
```

Returns: `{ total: number; groups?: { key: string | null; count: number; }[] | undefined; }`

## threads.defaultExecutionOptions

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ model: string; serviceTier: string; reasoningLevel: string; permissionMode: "accept-edits" | "auto" | "full"; source: "client/thread/start" | "client/turn/requested" | "client/turn/start"; seq?: number | undefined; } | null`

## threads.delete

`args`:

```ts
{
  childThreadsConfirmed: boolean;
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.editMessage

`args`:

```ts
{
  executionInputSources?: {
    model?: "client-preference" | "explicit";
    permissionMode?: "client-preference" | "explicit";
    reasoningLevel?: "client-preference" | "explicit";
    serviceTier?: "client-preference" | "explicit";
  };
  expectedRequestSequence?: number;
  input: ({
    mentions: { end, resource, start }[];
    text: string;
    type: "text";
    visibility?: "agent-only";
  } | {
    type: "image";
    url: string;
    visibility?: "agent-only";
  } | {
    hostId?: string;
    path: string;
    sourceProjectId?: string;
    type: "localImage";
    visibility?: "agent-only";
  } | {
    hostId?: string;
    mimeType?: string;
    name?: string;
    path: string;
    sizeBytes?: number;
    sourceProjectId?: string;
    type: "localFile";
    visibility?: "agent-only";
  })[];
  model?: string;
  operationId: string;
  originPluginId?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  reasoningLevel?: string;
  senderThreadId?: string;
  serviceTier?: string;
  threadId: string;
}
```

Deeper fields are named only. The whole shape: `references/full/threads.editMessage.md`.

Returns: `{ ok: true; operationId: string; requestSequence: number; }`

## threads.experimental_export

**Cannot be called from a script (binary).** It returns raw bytes (Uint8Array), which cannot cross into a script as JSON. Read the file on a machine with the read tool instead.

Download the thread as a thread file: zstd-compressed JSONL with a header line, then the thread's rows, every event in sequence order and its attachments. A deleted thread can still be exported until its purge starts. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  threadId: string;
}
```

Returns: `Uint8Array<ArrayBufferLike>`

## threads.experimental_headState

The thread's head state: to-dos, provider slash commands, session options, extension states, plan prompt mode, model fallback, and context usage, as of its latest event. Read from the latest stored state events without building a timeline window; the latest timeline page embeds the same values. `pendingTodos` and `activePromptMode` are null unless the thread is active. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ activePromptMode: { mode: "plan"; providerId: string; prompt: string; } | null; contextWindowUsage: { usedTokens: number; modelContextWindow: number; estimated: boolean; snapshot?: { capturedAt: string; providerSessionId: string; providerTurnId: string | null; model: string; usedTokens: number; c…`

## threads.experimental_import

**Cannot be called from a script (binary).** It takes file bytes (ArrayBuffer), and a script can only pass JSON. Write the file on a machine with the write tool, or run a command there.

Import a thread file: recreates a deleted thread in its project. A recreated archived thread counts as archived now. Rejects a thread that still exists or is still being deleted, and a file whose project is not on this server. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  file: unknown;
}
```

Returns: `{ threadId: string; rows: number; }`

## threads.experimental_listAncestors

Each of `threadIds` (1–200 per request) that exists, with `ancestorIds` from its parent up to the root (empty for a root thread); archived and deleted threads included, unknown ids omitted. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  threadIds: string[];
}
```

Returns: `{ threads: { threadId: string; ancestorIds: string[]; }[]; }`

## threads.experimental_listCascade

Each of `threadIds` (1–200 per request) that exists and is not deleted, with `cascadeThreadIds`: the visible threads that archiving (`action: "archive"`) or deleting (`action: "delete"`) it would also affect, matching the cascade `archiveAll` and `delete` apply. Archive omits threads already archived; delete includes them. Hidden threads, deleted threads and unknown ids are omitted. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  action: "archive" | "delete";
  threadIds: string[];
}
```

Returns: `{ threads: { threadId: string; cascadeThreadIds: string[]; }[]; }`

## threads.experimental_listDescendants

Each of `threadIds` (1–200 per request) that exists and is not deleted, with `descendantIds` for every thread below it, children first (empty for a leaf). Archived and hidden descendants are omitted unless `includeArchived` / `includeHidden` is true; threads below them are still returned. Deleted threads and unknown ids are always omitted. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  includeArchived?: boolean;
  includeHidden?: boolean;
  threadIds: string[];
}
```

Returns: `{ threads: { threadId: string; descendantIds: string[]; }[]; }`

## threads.experimental_listPluginMetadata

`pluginId`'s metadata for each of `threadIds` (1–200 per request) that has any, as `{ threadId, metadata }` rows; archived and deleted threads included. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  pluginId: string;
  threadIds: string[];
}
```

Returns: `{ threads: { threadId: string; metadata: JsonObject; }[]; }`

## threads.experimental_regenerateTitle

Generate a new title from the thread's first task message, its latest user messages, and the agent's latest replies, in the task's language. The current title is kept when it still fits, when no title service is available, or when generation fails, and the call rejects with the reason on failure. Experimental: see docs/api_to_audit.md.

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.fork

`args`:

```ts
{
  agentContextSeed?: ({
    mentions: { end, resource, start }[];
    text: string;
    type: "text";
    visibility: "agent-only";
  } | {
    type: "image";
    url: string;
    visibility: "agent-only";
  } | {
    hostId?: string;
    path: string;
    sourceProjectId?: string;
    type: "localImage";
    visibility: "agent-only";
  } | {
    hostId?: string;
    mimeType?: string;
    name?: string;
    path: string;
    sizeBytes?: number;
    sourceProjectId?: string;
    type: "localFile";
    visibility: "agent-only";
  })[];
  environment?: {
    environmentId: string;
    type: "reuse";
  } | {
    hostId?: string;
    type: "host";
    workspace: { branch?, path, type } | { baseBranch, type } | { type };
  } | {
    type: "project-default";
  } | {
    environmentProviderId: string;
    inputs: unknown;
    machine?: { hostId, type } | { inputs, machineProviderId, type };
    type: "provider";
  };
  input?: ({
    mentions: { end, resource, start }[];
    text: string;
    type: "text";
    visibility?: "agent-only";
  } | {
    type: "image";
    url: string;
    visibility?: "agent-only";
  } | {
    hostId?: string;
    path: string;
    sourceProjectId?: string;
    type: "localImage";
    visibility?: "agent-only";
  } | {
    hostId?: string;
    mimeType?: string;
    name?: string;
    path: string;
    sizeBytes?: number;
    sourceProjectId?: string;
    type: "localFile";
    visibility?: "agent-only";
  })[];
  lifecycleOwnerThreadId?: string;
  origin?: "app" | "cli" | "plugin" | "sdk";
  originPluginId?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  pluginMetadata?: { [key: string]: unknown };
  sourceSeqEnd?: number;
  sourceThreadId: string;
  title?: string;
  visibility?: "hidden" | "visible";
}
```

Deeper fields are named only. The whole shape: `references/full/threads.fork.md`.

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.get

`args`:

```ts
{
  include?: string;
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.getPluginMetadata

`args`:

```ts
{
  pluginId: string;
  threadId: string;
}
```

Returns: `JsonObject`

## threads.list

A page of the threads that match every filter given; `limit`, the page size, is required. `threadIds` reads up to 200 threads by ID in one call, which is how to read the status of many threads at once.

`args`:

```ts
{
  archived?: boolean;
  environmentId?: string;
  hasParent?: boolean;
  hostId?: string;
  includeHidden?: boolean;
  limit: number;
  offset?: number;
  originKind?: "fork";
  originPluginId?: string;
  parentThreadId?: string;
  projectId?: string;
  sectionId?: string;
  sourceThreadId?: string;
  threadIds?: string[];
  unsectioned?: boolean;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.listRunning

`args` (optional):

```ts
{
}
```

Returns: `{ id: string; hostId: string | null; }[]`

## threads.markRead

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.markUnread

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.message

`args`:

```ts
{
  after?: number;
  before?: number;
  seq: number;
  threadId: string;
}
```

Returns: `{ message: { id: string; threadId: string; turnId: string | null; sourceSeqStart: number; sourceSeqEnd: number; startedAt: number; createdAt: number; kind: "conversation"; messageSeq: number; text: string; attachments: { webImages: number; localImages: number; localFiles: number; imageUrls: string[…`

## threads.open

`args`:

```ts
{
  file: {
    lineNumber: number | null;
    path: string;
    source: "host" | "thread-storage" | "workspace";
  } | null;
  split?: "down" | "left" | "replace" | "right" | "top";
  threadId: string;
}
```

Returns: `{ delivered: number; }`

## threads.output

`args`:

```ts
{
  threadId: string;
}
```

Returns: `ThreadOutputResponse`

## threads.paneAction

`args`:

```ts
{
  action: "clear-spotlight" | "maximize" | "restore" | "spotlight" | "toggle";
  threadId: string;
}
```

Returns: `{ delivered: number; }`

## threads.pin

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.promptHistory

`args`:

```ts
{
  limit?: string | number;
  threadId: string;
}
```

Returns: `{ id: string; createdAt: number; input: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId: string; label: string; projectId?: string | undefined; } | { kind: "project"; projectId: string; label: string; } | { kind: "section"; sectionId: stri…`

## threads.reorderPinned

`args`:

```ts
{
  nextThreadId: string | null;
  previousThreadId: string | null;
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.resolveMentions

`args`:

```ts
{
  threadIds: string[];
}
```

Returns: `{ threadId: string; projectId: string; label: string; }[]`

## threads.restoreEnvironment

Ask the environment provider to restore the destroyed environment of a thread and attach it; the provider decides what restoring means, such as checking the recorded branch out again. Sends fail until this runs. Starts no turn: the thread settles back to `idle` once the environment is ready. Refused unless the thread's `canRestoreEnvironment` is true.

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.retry

Re-submit a failed turn. The retry is an ordinary dispatch attempt, so a `sendAt` in the future queues it on the clock and a `message.dispatch` hook can still hold it; the response says which of the two happened. Refused unless the thread's `failedTurn` is set and its `retryQueued` is false.

`args`:

```ts
{
  reason?: string;
  sendAt?: number;
  threadId: string;
  turnRequestId?: string;
}
```

Returns: `{ ok: true; delivery: "sent"; turnRequestId: string; attempt: number; } | { ok: true; delivery: "queued"; turnRequestId: string; attempt: number; queuedMessageId: string; waitingOn: { kind: "time"; } | { kind: "thread-busy"; } | { kind: "stopping"; } | { kind: "turn-starting"; } | { kind: "provisio…`

## threads.search

`args`:

```ts
{
  limitPerGroup?: string | number;
  query: string;
}
```

Returns: `{ active: { total: number; totalCapped: boolean; results: { thread: { id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stoppi…`

## threads.send

`args`:

```ts
{
  compactFirst?: true;
  executionInputSources?: {
    model?: "client-preference" | "explicit";
    permissionMode?: "client-preference" | "explicit";
    reasoningLevel?: "client-preference" | "explicit";
    serviceTier?: "client-preference" | "explicit";
  };
  input: ({
    mentions: { end, resource, start }[];
    text: string;
    type: "text";
    visibility?: "agent-only";
  } | {
    type: "image";
    url: string;
    visibility?: "agent-only";
  } | {
    hostId?: string;
    path: string;
    sourceProjectId?: string;
    type: "localImage";
    visibility?: "agent-only";
  } | {
    hostId?: string;
    mimeType?: string;
    name?: string;
    path: string;
    sizeBytes?: number;
    sourceProjectId?: string;
    type: "localFile";
    visibility?: "agent-only";
  })[];
  mode: "auto" | "queue-if-active" | "start" | "steer" | "steer-if-active" | "steer-if-supported";
  model?: string;
  originPluginId?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  pluginSubmission?: {
    data: unknown;
    pluginId: string;
  };
  reasoningLevel?: string;
  sendAt?: number;
  senderThreadId?: string;
  serviceTier?: string;
  threadId: string;
}
```

Deeper fields are named only. The whole shape: `references/full/threads.send.md`.

Returns: `{ ok: true; delivery: "sent"; messageSequence: number | null; } | { ok: true; delivery: "queued"; queuedMessage: { id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; con…`

## threads.sidebarPage

`args` (optional):

```ts
{
  cursor?: string;
  limit?: number;
  sectionId?: string;
  unsectioned?: boolean;
}
```

Returns: `{ threads: { id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadI…`

## threads.spawn

Start a thread with its first message. `environment` says where it works. A provider that runs in the bb server (`placement: "server"`, such as bb harness) has no environment, so for it `environment` is not made or reused: anything but `project-default` is a hint the agent is told once, with the first message, and `project-default` leaves the agent to decide.

`args`:

```ts
{
  environment: {
    environmentId: string;
    type: "reuse";
  } | {
    hostId?: string;
    type: "host";
    workspace: { branch?, path, type } | { baseBranch, type } | { type };
  } | {
    type: "project-default";
  } | {
    environmentProviderId: string;
    inputs: unknown;
    machine?: { hostId, type } | { inputs, machineProviderId, type };
    type: "provider";
  };
  executionInputSources?: {
    model?: "client-preference" | "explicit";
    permissionMode?: "client-preference" | "explicit";
    providerId?: "client-preference" | "explicit";
    reasoningLevel?: "client-preference" | "explicit";
    serviceTier?: "client-preference" | "explicit";
  };
  input: ({
    mentions: { end, resource, start }[];
    text: string;
    type: "text";
    visibility?: "agent-only";
  } | {
    type: "image";
    url: string;
    visibility?: "agent-only";
  } | {
    hostId?: string;
    path: string;
    sourceProjectId?: string;
    type: "localImage";
    visibility?: "agent-only";
  } | {
    hostId?: string;
    mimeType?: string;
    name?: string;
    path: string;
    sizeBytes?: number;
    sourceProjectId?: string;
    type: "localFile";
    visibility?: "agent-only";
  })[];
  lifecycleOwnerThreadId?: string;
  model?: string;
  origin?: "app" | "cli" | "plugin" | "sdk";
  originKind?: "fork" | null;
  originPluginId?: string;
  parentNotifications?: "auto" | "off" | "stuck";
  parentThreadId?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  pinned?: boolean;
  pluginMetadata?: { [key: string]: unknown };
  pluginSubmission?: {
    data: unknown;
    pluginId: string;
  };
  projectId: string;
  providerId?: string;
  reasoningLevel?: string;
  sectionId?: string | null;
  sendAt?: number;
  senderThreadId?: string;
  serviceTier?: string;
  sessionOptions?: { [key: string]: unknown };
  sourceSeqEnd?: number;
  sourceThreadId?: string;
  startedOnBehalfOf?: {
    initiator: "agent" | "system";
    senderThreadId: string;
  } | null;
  title?: string;
  visibility?: "hidden" | "visible";
} | {
  environment: {
    environmentId: string;
    type: "reuse";
  } | {
    hostId?: string;
    type: "host";
    workspace: { branch?, path, type } | { baseBranch, type } | { type };
  } | {
    type: "project-default";
  } | {
    environmentProviderId: string;
    inputs: unknown;
    machine?: { hostId, type } | { inputs, machineProviderId, type };
    type: "provider";
  };
  executionInputSources?: {
    model?: "client-preference" | "explicit";
    permissionMode?: "client-preference" | "explicit";
    providerId?: "client-preference" | "explicit";
    reasoningLevel?: "client-preference" | "explicit";
    serviceTier?: "client-preference" | "explicit";
  };
  lifecycleOwnerThreadId?: string;
  model?: string;
  origin?: "app" | "cli" | "plugin" | "sdk";
  originKind?: "fork" | null;
  originPluginId?: string;
  parentNotifications?: "auto" | "off" | "stuck";
  parentThreadId?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  pinned?: boolean;
  pluginMetadata?: { [key: string]: unknown };
  pluginSubmission?: {
    data: unknown;
    pluginId: string;
  };
  projectId: string;
  prompt: string;
  providerId?: string;
  reasoningLevel?: string;
  sectionId?: string | null;
  sendAt?: number;
  senderThreadId?: string;
  serviceTier?: string;
  sessionOptions?: { [key: string]: unknown };
  sourceSeqEnd?: number;
  sourceThreadId?: string;
  startedOnBehalfOf?: {
    initiator: "agent" | "system";
    senderThreadId: string;
  } | null;
  title?: string;
  visibility?: "hidden" | "visible";
}
```

Deeper fields are named only. The whole shape: `references/full/threads.spawn.md`.

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.stop

Stop the thread's work and release its loaded runtime. An explicit stop wins over running work: a turn the machine still runs while the thread looks idle or failed, or a turn that starts while the stop is delivered, is interrupted. The call waits for the interrupt attempt; if the machine cannot confirm it, the thread remains stopping. Inspect its status before treating the stop as confirmed.

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; } & { status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; }`

## threads.storageFiles

`args`:

```ts
{
  limit?: string | number;
  query?: string;
  threadId: string;
}
```

Returns: `{ files: { path: string; name: string; }[]; truncated: boolean; storageRootPath: string; }`

## threads.storageLocation

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ hostId: string; storageRootPath: string; }`

## threads.storagePaths

`args`:

```ts
{
  includeDirectories: boolean | "false" | "true";
  includeFiles: boolean | "false" | "true";
  limit?: string | number;
  query?: string;
  threadId: string;
}
```

Returns: `{ paths: { kind: "file" | "directory"; path: string; name: string; score: number; positions: number[]; }[]; truncated: boolean; storageRootPath: string; }`

## threads.timeline

A page of the thread's timeline, the rows the app shows: the latest page unless a cursor is given. `beforeAnchorSeq` and `beforeAnchorId` are that cursor and go together: both come from `timelinePage.olderCursor` of the page read before, unchanged (`anchorSeq` may also be a decimal string), and there is no older page once `olderCursor` is null. They are not an event sequence to choose: for the messages around one sequence use `threads.message`, and for stored events `threads.events.list`. With `afterTag`, the `tag` of an earlier read, the result can be the `delta` since that read instead of a page.

`args`:

```ts
{
  afterTag?: string;
  beforeAnchorId?: string;
  beforeAnchorSeq?: string | number;
  deferContent?: boolean | "false" | "true";
  includeNestedRows?: boolean | "false" | "true";
  segmentLimit?: string | number;
  threadId: string;
}
```

Returns: `{ maxSeq: number; tag: string; delta: { afterTag: string; upsertRows: TimelineRow[]; fields: { contextWindowUsage?: { usedTokens: number; modelContextWindow: number; estimated: boolean; snapshot?: { capturedAt: string; providerSessionId: string; providerTurnId: string | null; model: string; usedTok…`

## threads.timelineTurnSummaryDetails

`args`:

```ts
{
  beforeCursor?: string;
  deferContent?: boolean | "false" | "true";
  itemId?: string;
  sourceSeqEnd: string | number;
  sourceSeqStart: string | number;
  threadId: string;
  turnId: string;
}
```

Returns: `{ rows: TimelineRow[]; olderCursor?: string | null | undefined; historySnapshot?: string | undefined; }`

## threads.unarchive

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.unpin

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.update

`args`:

```ts
{
  model?: string | null;
  parentNotifications?: "auto" | "off" | "stuck";
  parentThreadId?: string | null;
  reasoningLevel?: string | null;
  sectionId?: string | null;
  sessionOptions?: { [key: string]: unknown };
  threadId: string;
  title?: string | null;
  visibility?: "hidden" | "visible";
}
```

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`

## threads.updatePluginMetadata

`args`:

```ts
{
  pluginId: string;
  remove?: string[];
  set?: { [key: string]: unknown };
  threadId: string;
}
```

Returns: `JsonObject`

## threads.wait

`args`:

```ts
{
  event?: string;
  status?: "active" | "error" | "idle" | "pending" | "starting" | "stopping";
  threadId: string;
  timeoutMs?: number;
}
```

Returns: `{ event: NonNullable<ThreadEventWaitResult>; matched: true; target: { kind: "event"; eventType: string; }; threadId: string; } | { matched: true; target: { kind: "status"; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; }; thread: ThreadGetResult; threadId: string; }`

The types named above are in `references/threads.types.md`.
