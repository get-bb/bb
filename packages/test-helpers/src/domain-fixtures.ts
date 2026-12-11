import type {
  Environment,
  Host,
  ProviderInfo,
  Thread,
  ThreadListEntry,
  ThreadQueuedMessage,
  ThreadWithRuntime,
} from "@bb/domain";

type ProviderInfoOverrides = Omit<
  Partial<ProviderInfo>,
  "capabilities" | "maintenance"
> & {
  capabilities?: Partial<ProviderInfo["capabilities"]>;
  maintenance?: Partial<ProviderInfo["maintenance"]>;
};
type ThreadWithRuntimeOverrides = Omit<
  Partial<ThreadWithRuntime>,
  "runtime"
> & {
  runtime?: Partial<ThreadWithRuntime["runtime"]>;
};
type ThreadListEntryOverrides = Omit<
  Partial<ThreadListEntry>,
  "activity" | "runtime"
> & {
  activity?: Partial<ThreadListEntry["activity"]>;
  runtime?: Partial<ThreadListEntry["runtime"]>;
};

export function makeEnvironment(
  overrides: Partial<Environment> = {},
): Environment {
  return {
    id: "env_test",
    name: null,
    projectId: "proj_test",
    hostId: "host_test",
    path: "/workspace",
    additionalPaths: [],
    isGitRepo: true,
    isWorktree: true,
    branchName: "feature/test",
    baseBranch: "main",
    defaultBranch: "main",
    mergeBaseBranch: null,
    status: "ready",
    statusMessage: null,
    environmentProviderId: "git-worktree",
    environmentProviderSelection: {
      machine: { type: "existing", hostId: "host_test" },
      inputs: { branch: { kind: "named", name: "main" } },
    },
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: true,
    heldBy: null,
    workspaceProvisionType: "managed-worktree",
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

export function makeHost(overrides: Partial<Host> = {}): Host {
  return {
    id: "host_test",
    name: "Test host",
    type: "persistent",
    status: "connected",
    machineProviderId: null,
    ownerThreadId: null,
    kind: null,
    os: null,
    model: null,
    detectedKind: null,
    kindOverride: null,
    notifyWhenOffline: null,
    warnWhenOffline: true,
    lifecycle: {
      phase: "active",
      suspendedAt: null,
      message: null,
      pendingLog: "",
      teardown: null,
    },
    lastSeenAt: null,
    route: null,
    maxPermissionMode: "full",
    lastRejectedProtocolVersion: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

export function makeProviderInfo(
  overrides: ProviderInfoOverrides & Pick<ProviderInfo, "id">,
): ProviderInfo {
  const id = overrides.id;
  const provider: ProviderInfo = {
    id,
    pluginId: `provider-${id}`,
    displayName: id,
    logoUrl: `/api/v1/system/providers/${id}/logo`,
    available: true,
    maintenance: { health: false, usage: false, installation: false },
    composerActions: [],
    completedTurnDisplay: "collapse",
    capabilities: {
      supportsThreadArchive: true,
      supportsThreadRename: true,
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      supportsFork: true,
      supportsSessionRewind: false,
      modelCatalogScope: "workspace",
      permissionModes: ["accept-edits", "auto", "full"],
    },
  };
  const capabilities = { ...provider.capabilities, ...overrides.capabilities };
  return {
    ...provider,
    ...(capabilities.supportsServiceTier
      ? {
          serviceTiers: [
            { id: "default", label: "Default" },
            { id: "fast", label: "Fast" },
          ],
        }
      : {}),
    ...overrides,
    maintenance: { ...provider.maintenance, ...overrides.maintenance },
    capabilities,
  };
}

export function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: "thr_test",
    projectId: "proj_test",
    environmentId: "env_test",
    providerId: "codex",
    title: "Test thread",
    titleFallback: "Test thread",
    sectionId: null,
    status: "idle",
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    originKind: null,
    originPluginId: null,
    visibility: "visible",
    parentNotifications: "auto",
    incomingMessageDisplay: "full",
    archivedAt: null,
    pinnedAt: null,
    deletedAt: null,
    lastReadAt: 100,
    latestAttentionAt: 100,
    createdAt: 0,
    updatedAt: 100,
    ...overrides,
  };
}

export function makeThreadWithRuntime(
  overrides: ThreadWithRuntimeOverrides = {},
): ThreadWithRuntime {
  const thread: ThreadWithRuntime = {
    ...makeThread(),
    runtime: { displayStatus: "idle", failure: null },
  };
  return {
    ...thread,
    ...overrides,
    runtime: { ...thread.runtime, ...overrides.runtime },
  };
}

export function makeThreadListEntry(
  overrides: ThreadListEntryOverrides = {},
): ThreadListEntry {
  const entry: ThreadListEntry = {
    ...makeThreadWithRuntime({
      id: "thr_sender",
      environmentId: null,
      title: "Sender thread",
      titleFallback: null,
    }),
    pinSortKey: null,
    statusChangedAt: 100,
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 0,
    },
    hasPendingInteraction: false,
    environmentHostId: null,
    environmentName: null,
    environmentBranchName: null,
    environmentPath: null,
    environmentStatus: null,
    environmentHostLifecycle: null,
    environmentProviderId: null,
    environmentIsWorktree: null,
    environmentWorkspaceDisplayKind: "other",
    queuedWork: "none",
    workEnvironmentIds: [],
  };
  return {
    ...entry,
    ...overrides,
    activity: { ...entry.activity, ...overrides.activity },
    runtime: { ...entry.runtime, ...overrides.runtime },
  };
}

export function makeThreadQueuedMessage(
  overrides: Partial<ThreadQueuedMessage> = {},
): ThreadQueuedMessage {
  return {
    id: "qmsg_test",
    origin: null,
    originPluginId: null,
    presentation: "message",
    initiator: "user",
    senderThreadId: null,
    threadId: "thr_test",
    content: [{ type: "text", text: "Queued message", mentions: [] }],
    model: "gpt-5.5",
    reasoningLevel: "medium",
    permissionMode: "auto",
    serviceTier: "default",
    groupWithNext: false,
    sendAt: null,
    state: "queued",
    waitingOn: null,
    failureReason: null,
    payload: { kind: "inline" },
    systemNotice: null,
    editable: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}
