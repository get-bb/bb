# bb SDK: threads.tabs

2 methods of `threads.tabs`: threads: read, start, send to, stop, organise.
Call one from a script with `await tools.bb({ method, args })`. Never pass `signal`.
Generated from the SDK's types by `scripts/generate-sdk-catalog.mjs`; do not edit.

## threads.tabs.get

`args`:

```ts
{
  threadId: string;
}
```

Returns: `{ revision: number; tabs: ({ id: string; kind: "thread-info"; } | { id: string; kind: "git-diff"; } | { id: string; kind: "plugin-fixed"; pluginId: string; tabId: string; } | { actionId: string; id: string; kind: "plugin-panel"; paramsJson: string | null; pluginId: string; title: string; fileOpener…`

## threads.tabs.update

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
    fileOpenerOwner?: { environmentId, hostId, kind, tab, threadId } | { environmentId, kind, projectId, tab, threadId } | { environmentId, kind, tab, threadId };
    id: string;
    kind: "plugin-panel";
    paramsJson: string | null;
    pluginId: string;
    title: string;
  } | {
    environmentId: string | null;
    id: string;
    kind: "workspace-file-preview";
    lineRange: { endLineNumber, startLineNumber } | null;
    path: string;
    projectId: string | null;
    source: { kind } | { kind } | { kind, ref };
    statusLabel: "deleted" | null;
  } | {
    environmentId: string | null;
    hostId: string | null;
    id: string;
    kind: "host-file-preview";
    lineRange: { endLineNumber, startLineNumber } | null;
    path: string;
    threadId: string | null;
  } | {
    environmentId: string | null;
    id: string;
    isPinned: boolean;
    kind: "thread-storage-file-preview";
    lineRange: { endLineNumber, startLineNumber } | null;
    path: string;
    threadId: string | null;
  } | {
    id: string;
    kind: "attachment-file-preview";
    name: string;
    path: string;
    projectId: string;
  } | {
    desktopTarget?: { generation, hostId, instanceId };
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
    target?: { environmentId?, hostId?, kind, threadId } | { environmentId, kind } | { cwd, hostId, kind };
    terminalId: string;
  })[];
  threadId: string;
}
```

Deeper fields are named only. The whole shape: `references/full/threads.tabs.update.md`.

Returns: `{ revision: number; tabs: ({ id: string; kind: "thread-info"; } | { id: string; kind: "git-diff"; } | { id: string; kind: "plugin-fixed"; pluginId: string; tabId: string; } | { actionId: string; id: string; kind: "plugin-panel"; paramsJson: string | null; pluginId: string; title: string; fileOpener…`

The types named above are in `references/threads.types.md`.
