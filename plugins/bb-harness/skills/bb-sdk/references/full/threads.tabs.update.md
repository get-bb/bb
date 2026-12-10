# threads.tabs.update

The whole shape of its arguments.

`args`:

```ts
{
  expectedRevision: number;
  tabs: ({
    id: string;
    kind: "thread-info";
  } | {
    id: string;
    kind: "git-diff";
  } | {
    id: string;
    kind: "plugin-fixed";
    pluginId: string;
    tabId: string;
  } | {
    actionId: string;
    fileOpenerOwner?: {
      environmentId: string | null;
      hostId: string | null;
      kind: "host-file-preview";
      tab: {
        lineRange: {
          endLineNumber: number;
          startLineNumber: number;
        } | null;
        path: string;
      };
      threadId: string | null;
    } | {
      environmentId: string | null;
      kind: "workspace-file-preview";
      projectId: string | null;
      tab: {
        lineRange: {
          endLineNumber: number;
          startLineNumber: number;
        } | null;
        path: string;
        source: {
          kind: "working-tree";
        } | {
          kind: "head";
        } | {
          kind: "merge-base";
          ref: string;
        };
        statusLabel: "deleted" | null;
      };
      threadId: string | null;
    } | {
      environmentId: string | null;
      kind: "thread-storage-file-preview";
      tab: {
        lineRange: {
          endLineNumber: number;
          startLineNumber: number;
        } | null;
        path: string;
      };
      threadId: string;
    };
    id: string;
    kind: "plugin-panel";
    paramsJson: string | null;
    pluginId: string;
    title: string;
  } | {
    environmentId: string | null;
    id: string;
    kind: "workspace-file-preview";
    lineRange: {
      endLineNumber: number;
      startLineNumber: number;
    } | null;
    path: string;
    projectId: string | null;
    source: {
      kind: "working-tree";
    } | {
      kind: "head";
    } | {
      kind: "merge-base";
      ref: string;
    };
    statusLabel: "deleted" | null;
  } | {
    environmentId: string | null;
    hostId: string | null;
    id: string;
    kind: "host-file-preview";
    lineRange: {
      endLineNumber: number;
      startLineNumber: number;
    } | null;
    path: string;
    threadId: string | null;
  } | {
    environmentId: string | null;
    id: string;
    isPinned: boolean;
    kind: "thread-storage-file-preview";
    lineRange: {
      endLineNumber: number;
      startLineNumber: number;
    } | null;
    path: string;
    threadId: string | null;
  } | {
    id: string;
    kind: "attachment-file-preview";
    name: string;
    path: string;
    projectId: string;
  } | {
    desktopTarget?: {
      generation: string;
      hostId: string;
      instanceId: string;
    };
    environmentId: string | null;
    id: string;
    kind: "browser";
    title: string | null;
    url: string;
  } | {
    id: string;
    kind: "new-tab";
  } | {
    id: string;
    kind: "side-chat";
    sourceMessageText: string;
    sourceSeqEnd: number | null;
    threadId: string | null;
    title: string;
  } | {
    id: string;
    kind: "terminal";
    target?: {
      environmentId?: string;
      hostId?: string;
      kind: "thread";
      threadId: string;
    } | {
      environmentId: string;
      kind: "environment";
    } | {
      cwd: string | null;
      hostId: string;
      kind: "host_path";
    };
    terminalId: string;
  })[];
  threadId: string;
}
```

## Types named above

### ThreadTabsUpdateArgs

```ts
{
  expectedRevision: number;
  tabs: ({
    id: string;
    kind: "thread-info";
  } | {
    id: string;
    kind: "git-diff";
  } | {
    id: string;
    kind: "plugin-fixed";
    pluginId: string;
    tabId: string;
  } | {
    actionId: string;
    fileOpenerOwner?: {
      environmentId: string | null;
      hostId: string | null;
      kind: "host-file-preview";
      tab: {
        lineRange: {
          endLineNumber: number;
          startLineNumber: number;
        } | null;
        path: string;
      };
      threadId: string | null;
    } | {
      environmentId: string | null;
      kind: "workspace-file-preview";
      projectId: string | null;
      tab: {
        lineRange: {
          endLineNumber: number;
          startLineNumber: number;
        } | null;
        path: string;
        source: {
          kind: "working-tree";
        } | {
          kind: "head";
        } | {
          kind: "merge-base";
          ref: string;
        };
        statusLabel: "deleted" | null;
      };
      threadId: string | null;
    } | {
      environmentId: string | null;
      kind: "thread-storage-file-preview";
      tab: {
        lineRange: {
          endLineNumber: number;
          startLineNumber: number;
        } | null;
        path: string;
      };
      threadId: string;
    };
    id: string;
    kind: "plugin-panel";
    paramsJson: string | null;
    pluginId: string;
    title: string;
  } | {
    environmentId: string | null;
    id: string;
    kind: "workspace-file-preview";
    lineRange: {
      endLineNumber: number;
      startLineNumber: number;
    } | null;
    path: string;
    projectId: string | null;
    source: {
      kind: "working-tree";
    } | {
      kind: "head";
    } | {
      kind: "merge-base";
      ref: string;
    };
    statusLabel: "deleted" | null;
  } | {
    environmentId: string | null;
    hostId: string | null;
    id: string;
    kind: "host-file-preview";
    lineRange: {
      endLineNumber: number;
      startLineNumber: number;
    } | null;
    path: string;
    threadId: string | null;
  } | {
    environmentId: string | null;
    id: string;
    isPinned: boolean;
    kind: "thread-storage-file-preview";
    lineRange: {
      endLineNumber: number;
      startLineNumber: number;
    } | null;
    path: string;
    threadId: string | null;
  } | {
    id: string;
    kind: "attachment-file-preview";
    name: string;
    path: string;
    projectId: string;
  } | {
    desktopTarget?: {
      generation: string;
      hostId: string;
      instanceId: string;
    };
    environmentId: string | null;
    id: string;
    kind: "browser";
    title: string | null;
    url: string;
  } | {
    id: string;
    kind: "new-tab";
  } | {
    id: string;
    kind: "side-chat";
    sourceMessageText: string;
    sourceSeqEnd: number | null;
    threadId: string | null;
    title: string;
  } | {
    id: string;
    kind: "terminal";
    target?: {
      environmentId?: string;
      hostId?: string;
      kind: "thread";
      threadId: string;
    } | {
      environmentId: string;
      kind: "environment";
    } | {
      cwd: string | null;
      hostId: string;
      kind: "host_path";
    };
    terminalId: string;
  })[];
  threadId: string;
}
```

Returns: `{ revision: number; tabs: ({ id: string; kind: "thread-info"; } | { id: string; kind: "git-diff"; } | { id: string; kind: "plugin-fixed"; pluginId: string; tabId: string; } | { actionId: string; id: string; kind: "plugin-panel"; paramsJson: string | null; pluginId: string; title: string; fileOpener…`
