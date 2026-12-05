# threads.fork

The whole shape of its arguments.

`args`:

```ts
{
  agentContextSeed?: ({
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
    workspace: {
      branch?: {
        kind: "existing";
        name: string;
      } | {
        baseBranch: string;
        kind: "new";
      };
      path: string | null;
      type: "unmanaged";
    } | {
      baseBranch: {
        kind: "named";
        name: string;
      } | {
        kind: "default";
      };
      type: "managed-worktree";
    } | {
      type: "personal";
    };
  } | {
    type: "project-default";
  } | {
    environmentProviderId: string;
    inputs: unknown;
    machine?: {
      hostId: string;
      type: "existing";
    } | {
      inputs: unknown;
      machineProviderId: string;
      type: "new";
    };
    type: "provider";
  };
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

## Types named above

### ThreadForkArgs

```ts
{
  agentContextSeed?: ({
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
    workspace: {
      branch?: {
        kind: "existing";
        name: string;
      } | {
        baseBranch: string;
        kind: "new";
      };
      path: string | null;
      type: "unmanaged";
    } | {
      baseBranch: {
        kind: "named";
        name: string;
      } | {
        kind: "default";
      };
      type: "managed-worktree";
    } | {
      type: "personal";
    };
  } | {
    type: "project-default";
  } | {
    environmentProviderId: string;
    inputs: unknown;
    machine?: {
      hostId: string;
      type: "existing";
    } | {
      inputs: unknown;
      machineProviderId: string;
      type: "new";
    };
    type: "provider";
  };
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

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`
