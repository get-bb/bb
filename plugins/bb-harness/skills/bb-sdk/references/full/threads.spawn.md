# threads.spawn

Start a thread with its first message. `environment` says where it works. A provider that runs in the bb server (`placement: "server"`, such as bb harness) has no environment, so for it `environment` is not made or reused: anything but `project-default` is a hint the agent is told once, with the first message, and `project-default` leaves the agent to decide.

The whole shape of its arguments.

`args`:

```ts
{
  environment: {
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
  executionInputSources?: {
    model?: "client-preference" | "explicit";
    permissionMode?: "client-preference" | "explicit";
    providerId?: "client-preference" | "explicit";
    reasoningLevel?: "client-preference" | "explicit";
    serviceTier?: "client-preference" | "explicit";
  };
  input: ({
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

Returns: `{ id: string; projectId: string; environmentId: string | null; providerId: string; title: string | null; titleFallback: string | null; sectionId: string | null; status: "error" | "pending" | "active" | "idle" | "starting" | "stopping"; parentThreadId: string | null; lifecycleOwnerThreadId: string |…`
