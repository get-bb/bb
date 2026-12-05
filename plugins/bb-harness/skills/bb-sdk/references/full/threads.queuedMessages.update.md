# threads.queuedMessages.update

The whole shape of its arguments.

`args`:

```ts
{
  expectedUpdatedAt: number;
  input?: ({
    caption?: string;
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
  model?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  queuedMessageId: string;
  reasoningLevel?: string;
  sendAt?: number | null;
  serviceTier?: string;
  threadId: string;
}
```

## Types named above

### ThreadQueuedMessageUpdateArgs

```ts
{
  expectedUpdatedAt: number;
  input?: ({
    caption?: string;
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
  model?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  queuedMessageId: string;
  reasoningLevel?: string;
  sendAt?: number | null;
  serviceTier?: string;
  threadId: string;
}
```

Returns: `{ id: string; origin: "plugin" | "app" | "cli" | "sdk" | null; originPluginId: string | null; initiator: "user" | "agent" | "system"; senderThreadId: string | null; threadId: string; content: ({ type: "text"; text: string; mentions: { start: number; end: number; resource: { kind: "thread"; threadId…`
