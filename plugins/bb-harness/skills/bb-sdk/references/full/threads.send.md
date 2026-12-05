# threads.send

The whole shape of its arguments.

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
    mentions: {
      end: number;
      resource: {
        kind: "thread";
        label: string;
        projectId?: string;
        threadId: string;
      } | {
        kind: "project";
        label: string;
        projectId: string;
      } | {
        kind: "section";
        label: string;
        sectionId: string;
      } | {
        entryKind: "directory" | "file";
        kind: "path";
        label: string;
        path: string;
        source: "thread-storage" | "workspace";
      } | {
        argumentHint: string | null;
        kind: "command";
        label: string;
        name: string;
        origin: "builtin" | "project" | "user";
        source: "command" | "skill";
        trigger: "/" | "$";
      } | {
        icon?: string | null;
        itemId: string;
        kind: "plugin";
        label: string;
        pluginId: string;
      } | {
        kind: "attachment";
        label: string;
        path: string;
      };
      start: number;
    }[];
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
  presentation?: "message" | "notification";
  reasoningLevel?: string;
  sendAt?: number;
  senderThreadId?: string;
  serviceTier?: string;
  threadId: string;
}
```

## Types named above

### ThreadSendArgs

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
    mentions: {
      end: number;
      resource: {
        kind: "thread";
        label: string;
        projectId?: string;
        threadId: string;
      } | {
        kind: "project";
        label: string;
        projectId: string;
      } | {
        kind: "section";
        label: string;
        sectionId: string;
      } | {
        entryKind: "directory" | "file";
        kind: "path";
        label: string;
        path: string;
        source: "thread-storage" | "workspace";
      } | {
        argumentHint: string | null;
        kind: "command";
        label: string;
        name: string;
        origin: "builtin" | "project" | "user";
        source: "command" | "skill";
        trigger: "/" | "$";
      } | {
        icon?: string | null;
        itemId: string;
        kind: "plugin";
        label: string;
        pluginId: string;
      } | {
        kind: "attachment";
        label: string;
        path: string;
      };
      start: number;
    }[];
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
  presentation?: "message" | "notification";
  reasoningLevel?: string;
  sendAt?: number;
  senderThreadId?: string;
  serviceTier?: string;
  threadId: string;
}
```

Returns: `{ ok: true; delivery: "sent"; messageSequence: number | null; } | { ok: true; delivery: "queued"; queuedMessage: { id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; presentation: "message" | "notification"; initiator: "user" | "agent" | "system"; senderThre…`
