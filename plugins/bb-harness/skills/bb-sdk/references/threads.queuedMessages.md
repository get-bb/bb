# bb SDK: threads.queuedMessages

9 methods of `threads.queuedMessages`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.queuedMessages.create

`args`:

```ts
{
  executionInputSources?: {
    model?: "client-preference" | "explicit";
    permissionMode?: "client-preference" | "explicit";
    reasoningLevel?: "client-preference" | "explicit";
    serviceTier?: "client-preference" | "explicit";
  };
  input: ({
    caption?: string;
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
  permissionMode?: "accept-edits" | "auto" | "full";
  reasoningLevel?: string;
  senderThreadId?: string;
  serviceTier?: string;
  threadId: string;
}
```

Deeper fields are named only. The whole shape: `references/full/threads.queuedMessages.create.md`.

Returns: `{ id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId…`

## threads.queuedMessages.delete

`args`:

```ts
{
  queuedMessageId: string;
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.queuedMessages.experimental_holdForEdit

`args`:

```ts
{
  queuedMessageId: string;
  threadId: string;
}
```

Returns: `{ leaseMs: number; }`

## threads.queuedMessages.experimental_releaseEditHold

`args`:

```ts
{
  queuedMessageId: string;
  threadId: string;
}
```

Returns: `{ ok: true; progress: "complete" | "in-progress"; }`

## threads.queuedMessages.list

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId…`

## threads.queuedMessages.reorder

`args`:

```ts
{
  groupBoundaryQueuedMessageId?: string;
  nextQueuedMessageId: string | null;
  previousQueuedMessageId: string | null;
  queuedMessageId: string;
  threadId: string;
}
```

Returns: `{ id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId…`

## threads.queuedMessages.send

`args`:

```ts
{
  mode: "auto" | "steer";
  queuedMessageId: string;
  threadId: string;
}
```

Returns: `{ ok: true; delivery: "sent"; } | { ok: true; delivery: "queued"; queuedMessage: { id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: str…`

## threads.queuedMessages.setGroupBoundary

`args`:

```ts
{
  expectedGroupedPrefixQueuedMessageIds: string[];
  groupBoundaryQueuedMessageId: string;
  threadId: string;
}
```

Returns: `{ id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId…`

## threads.queuedMessages.update

`args`:

```ts
{
  expectedUpdatedAt: number;
  input?: ({
    caption?: string;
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
  permissionMode?: "accept-edits" | "auto" | "full";
  queuedMessageId: string;
  reasoningLevel?: string;
  sendAt?: number | null;
  serviceTier?: string;
  threadId: string;
}
```

Deeper fields are named only. The whole shape: `references/full/threads.queuedMessages.update.md`.

Returns: `{ id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId…`

The types named above are in `references/threads.types.md`.
