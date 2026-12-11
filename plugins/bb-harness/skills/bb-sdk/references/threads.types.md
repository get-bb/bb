# bb SDK: types named in the pages of threads

### PluginThreadMetadataListArgs

```ts
{
  pluginId: string;
  threadIds: string[];
}
```

### SidebarThreadPageArgs

```ts
{
  cursor?: string;
  limit?: number;
  sectionId?: string;
  unsectioned?: boolean;
}
```

### ThreadActionArgs

```ts
{
  threadId: string;
}
```

### ThreadAncestorsListArgs

```ts
{
  threadIds: string[];
}
```

### ThreadBackgroundTaskTargetArgs

```ts
{
  itemId: string;
  threadId: string;
}
```

### ThreadCascadeListArgs

```ts
{
  action: "archive" | "delete";
  threadIds: string[];
}
```

### ThreadConversationOutlineArgs

```ts
{
  role?: "assistant" | "user";
  threadId: string;
}
```

### ThreadCountArgs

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

### ThreadDeleteArgs

```ts
{
  childThreadsConfirmed: boolean;
  threadId: string;
}
```

### ThreadDescendantsListArgs

```ts
{
  includeArchived?: boolean;
  includeHidden?: boolean;
  threadIds: string[];
}
```

### ThreadEditMessageArgs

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

### ThreadEnvironmentTargetArgs

```ts
{
  environmentId: string;
  threadId: string;
}
```

### ThreadEventWaitArgs

```ts
{
  afterSeq?: string | number;
  threadId: string;
  type: string;
  waitMs: string | number;
}
```

### ThreadEventsListArgs

```ts
{
  afterSeq?: string | number;
  beforeSeq?: string | number;
  limit?: string | number;
  order?: "asc" | "desc";
  threadId: string;
  types?: ("client/thread/start" | "client/turn/rejected" | "client/turn/requested" | "client/turn/start" | "item/agentMessage/delta" | "item/backgroundTask/completed" | "item/backgroundTask/progress" | "item/commandExecution/outputDelta" | "item/completed" | "item/delegation/completed" | "item/delegation/progress" | "item/fileChange/outputDelta" | "item/mcpToolCall/progress" | "item/plan/delta" | "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" | "item/started" | "item/toolCall/progress" | "provider.env-resolved" | "provider/error" | "provider/modelFallback" | "provider/rateLimits/updated" | "provider/unhandled" | "provider/warning" | "system/error" | "system/interaction/lifecycle" | "system/manager/user_message" | "system/operation" | "system/permissionGrant/lifecycle" | "system/provider-turn-watchdog" | "system/thread-provisioning" | "system/thread/interrupted" | "system/userQuestion/lifecycle" | "thread/compacted" | "thread/context/cleared" | "thread/contextWindowUsage/updated" | "thread/extensionState/updated" | "thread/goal/cleared" | "thread/goal/updated" | "thread/identity" | "thread/name/updated" | "thread/started" | "thread/tokenUsage/updated" | "turn/completed" | "turn/diff/updated" | "turn/input/accepted" | "turn/mainRun/updated" | "turn/plan/updated" | "turn/started")[];
}
```

### ThreadForkArgs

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

### ThreadGetArgs

```ts
{
  include?: string;
  threadId: string;
}
```

### ThreadImportArgs

```ts
{
  file: unknown;
}
```

### ThreadInteractionGetArgs

```ts
{
  interactionId: string;
  threadId: string;
}
```

### ThreadInteractionListArgs

```ts
{
  threadId: string;
}
```

### ThreadInteractionResolveArgs

```ts
{
  interactionId: string;
  resolution: {
    decision: "allow_once";
    grantedPermissions: { fileSystem, network } | null;
  } | {
    decision: "allow_for_session";
    grantedPermissions: { fileSystem, network } | null;
  } | {
    decision: "deny";
  } | {
    answers: { [key: string]: unknown };
    kind: "user_answer";
  } | {
    description?: { detail?, payload?, title? };
    kind: "plugin_submitted";
  } | {
    kind: "request_answer";
    value: unknown;
  };
  threadId: string;
}
```

### ThreadInteractionRespondArgs

```ts
{
  interactionId: string;
  threadId: string;
  value: unknown;
}
```

### ThreadInteractionTargetArgs

```ts
{
  interactionId: string;
  threadId: string;
}
```

### ThreadListArgs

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

### ThreadMcpSignInCompleteArgs

```ts
{
  callbackUrl?: string;
  scope?: string | null;
  server: string;
  threadId: string;
}
```

### ThreadMcpSignInStartArgs

```ts
{
  scope?: string | null;
  server: string;
  threadId: string;
}
```

### ThreadMessageArgs

```ts
{
  after?: number;
  before?: number;
  seq: number;
  threadId: string;
}
```

### ThreadOpenArgs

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

### ThreadOutputArgs

```ts
{
  threadId: string;
}
```

### ThreadPaneActionArgs

```ts
{
  action: "clear-spotlight" | "maximize" | "restore" | "spotlight" | "toggle";
  threadId: string;
}
```

### ThreadPinOrderArgs

```ts
{
  nextThreadId: string | null;
  previousThreadId: string | null;
  threadId: string;
}
```

### ThreadPluginMetadataArgs

```ts
{
  pluginId: string;
  threadId: string;
}
```

### ThreadPluginMetadataUpdateArgs

```ts
{
  pluginId: string;
  remove?: string[];
  set?: { [key: string]: unknown };
  threadId: string;
}
```

### ThreadPromptHistoryArgs

```ts
{
  limit?: string | number;
  threadId: string;
}
```

### ThreadQueueListArgs

```ts
{
  threadId?: string;
  waitHolder?: string;
}
```

### ThreadQueuedMessageArgs

```ts
{
  threadId: string;
}
```

### ThreadQueuedMessageCreateArgs

```ts
{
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
  model?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  reasoningLevel?: string;
  senderThreadId?: string;
  serviceTier?: string;
  threadId: string;
}
```

### ThreadQueuedMessageGroupBoundaryArgs

```ts
{
  expectedGroupedPrefixQueuedMessageIds: string[];
  groupBoundaryQueuedMessageId: string;
  threadId: string;
}
```

### ThreadQueuedMessageReorderArgs

```ts
{
  groupBoundaryQueuedMessageId?: string;
  nextQueuedMessageId: string | null;
  previousQueuedMessageId: string | null;
  queuedMessageId: string;
  threadId: string;
}
```

### ThreadQueuedMessageSendArgs

```ts
{
  mode: "auto" | "steer";
  queuedMessageId: string;
  threadId: string;
}
```

### ThreadQueuedMessageTargetArgs

```ts
{
  queuedMessageId: string;
  threadId: string;
}
```

### ThreadQueuedMessageUpdateArgs

```ts
{
  expectedUpdatedAt: number;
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
  model?: string;
  permissionMode?: "accept-edits" | "auto" | "full";
  queuedMessageId: string;
  reasoningLevel?: string;
  sendAt?: number | null;
  serviceTier?: string;
  threadId: string;
}
```

### ThreadResolveMentionsArgs

```ts
{
  threadIds: string[];
}
```

### ThreadRetryArgs

```ts
{
  reason?: string;
  sendAt?: number;
  threadId: string;
  turnRequestId?: string;
}
```

### ThreadSearchArgs

```ts
{
  limitPerGroup?: string | number;
  query: string;
}
```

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

### ThreadStatusArgs

```ts
{
  threadId: string;
}
```

### ThreadStorageFilesArgs

```ts
{
  limit?: string | number;
  query?: string;
  threadId: string;
}
```

### ThreadStoragePathsArgs

```ts
{
  includeDirectories: boolean | "false" | "true";
  includeFiles: boolean | "false" | "true";
  limit?: string | number;
  query?: string;
  threadId: string;
}
```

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
    target?: { environmentId?, kind, threadId } | { environmentId, kind } | { cwd, hostId, kind };
    terminalId: string;
  })[];
  threadId: string;
}
```

### ThreadTimelineArgs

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

### ThreadTimelineTurnSummaryDetailsArgs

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

### ThreadUpdateArgs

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

### ThreadWaitArgs

```ts
{
  event?: string;
  status?: "active" | "error" | "idle" | "pending" | "starting" | "stopping";
  threadId: string;
  timeoutMs?: number;
}
```
