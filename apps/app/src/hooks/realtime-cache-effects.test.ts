import {
  pluginTagScope,
  runTaggedRead,
  taggedQueryOptions,
} from "@bb/query-tags";
import {
  machineEnvironmentQueryKey,
  archivedThreadsListQueryKey,
  environmentQueryKey,
  environmentFilePreviewQueryKey,
  hostPathExistenceQueryKey,
  hostsQueryKey,
  hostProviderCliStatusQueryKey,
  projectPathsQueryKey,
  projectCommandsQueryKey,
  projectFilePreviewQueryKey,
  projectPromptHistoryQueryKey,
  projectSourceBranchesQueryKey,
  projectsQueryKey,
  serverMoveStatusQueryKey,
  systemAppUpdateQueryKey,
  sidebarNavigationQueryKey,
  systemConfigQueryKey,
  systemExecutionOptionsQueryKey,
  systemProvidersQueryKey,
  threadDefaultExecutionOptionsQueryKey,
  threadConversationOutlineQueryKey,
  threadQueuedMessagesQueryKey,
  threadListQueryKey,
  threadPromptHistoryQueryKey,
  threadQueryKey,
  threadTabsQueryKey,
  threadSearchQueryKey,
  terminalsQueryKey,
  threadStorageFilePreviewQueryKey,
  threadStorageFilesQueryKey,
  threadStorageLocationQueryKey,
  threadStoragePathsQueryKey,
  threadTimelineQueryKey,
  threadTimelineQueryKeyPrefix,
  threadTimelineTurnSummaryDetailsQueryKey,
  pluginContributionsQueryKey,
  pluginShellSummaryQueryKey,
  pluginSafeModeQueryKey,
  uiPreferencesQueryKey,
} from "./queries/query-keys";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import type { RealtimeSubscriptionTarget } from "@bb/server-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import { makeEnvironment, makeHost } from "@bb/test-helpers/domain-fixtures";
import { createAppQueryClient } from "@/lib/query-client";
import { schedulePluginFrontendReconcile } from "@/lib/plugin-frontend-lazy";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { hasThreadTimelineUnseenEvents } from "./cache-owners/thread-timeline-unseen-events";
import { systemEnvironmentProvidersQueryKey } from "./queries/environment-provider-queries";
import {
  createRealtimeCacheEffects,
  type RealtimeCacheEffectsVisibility,
} from "./realtime-cache-effects";

vi.mock(import("@/lib/plugin-frontend-lazy"), async (importOriginal) => ({
  ...(await importOriginal()),
  schedulePluginFrontendReconcile: vi.fn(),
}));

const PROJECT_PROMPT_HISTORY_THREAD_CHANGES = [
  "thread-created",
  "thread-deleted",
  "archived-changed",
] as const;
const NON_PROJECT_PROMPT_HISTORY_THREAD_CHANGES = [
  "parent-changed",
  "read-state-changed",
  "title-changed",
] as const;

interface CachedThreadListEntryFixture {
  environmentId?: string;
  hasPendingInteraction: boolean;
  id: string;
}

interface CachedSidebarNavigationProjectFixture {
  threads: CachedThreadListEntryFixture[];
}

interface CachedSidebarNavigationFixture {
  personalProject: CachedSidebarNavigationProjectFixture;
  projects: CachedSidebarNavigationProjectFixture[];
}

interface FakeVisibility extends RealtimeCacheEffectsVisibility {
  setVisible: (visible: boolean) => void;
}

const NO_THREAD_ACTIVITY = {
  activeBackgroundAgentCount: 0,
  activeBackgroundCommandCount: 0,
  activePlanModeCount: 0,
  activeWorkflowCount: 0,
} as const;

function createFakeVisibility(): FakeVisibility {
  let visible = true;
  const listeners = new Set<() => void>();
  return {
    isDocumentVisible: () => visible,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setVisible: (nextVisible) => {
      visible = nextVisible;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function createRealtimeEffectsTestContext(
  visibility?: RealtimeCacheEffectsVisibility,
  refreshSidebarWhileHidden?: boolean,
) {
  const queryClient = createAppQueryClient({
    defaultOptions: {
      queries: {
        gcTime: Infinity,
        retry: false,
      },
    },
    showMutationErrorToasts: false,
  });
  const effects = createRealtimeCacheEffects({
    queryClient,
    refreshSidebarWhileHidden,
    visibility,
  });
  const firstProjectHistoryKey = projectPromptHistoryQueryKey("project-1");
  const secondProjectHistoryKey = projectPromptHistoryQueryKey("project-2");
  const terminalKey = terminalsQueryKey({
    kind: "thread",
    threadId: "thr_1",
  });

  queryClient.setQueryData(firstProjectHistoryKey, []);
  queryClient.setQueryData(secondProjectHistoryKey, []);
  queryClient.setQueryData(terminalKey, { sessions: [] });

  return {
    effects,
    firstProjectHistoryKey,
    queryClient,
    secondProjectHistoryKey,
    terminalKey,
  };
}

function observeUiPreferences(client: QueryClient, read: () => number) {
  const observer = new QueryObserver(client, {
    queryKey: uiPreferencesQueryKey(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async () => read(),
  });
  return { observer, stop: observer.subscribe(() => {}) };
}

describe("startup and reconnect cache recovery", () => {
  it("reuses successful boot reads on initial connect and refreshes reconnect dependencies", async () => {
    vi.mocked(schedulePluginFrontendReconcile).mockClear();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const host = makeHost();
    const bootQueries = [
      {
        queryKey: systemConfigQueryKey(),
        data: makeSystemConfig({ primaryHostId: host.id }),
      },
      { queryKey: hostsQueryKey(), data: [host] },
      { queryKey: systemProvidersQueryKey(), data: [] },
      {
        queryKey: pluginShellSummaryQueryKey(),
        data: [makePluginShellSummary({ status: "running" })],
      },
      { queryKey: pluginSafeModeQueryKey(), data: false },
      { queryKey: pluginContributionsQueryKey(), data: [] },
      { queryKey: systemEnvironmentProvidersQueryKey({}), data: [] },
      {
        queryKey: threadConversationOutlineQueryKey("thr_1", "user"),
        data: { items: [] },
      },
      { queryKey: uiPreferencesQueryKey(), data: 1 },
    ];
    const fetchedAt = Date.now() - 100;
    const reads = bootQueries.map(({ queryKey, data }) => {
      const read = vi.fn(async () => data);
      const observer = new QueryObserver(queryClient, {
        queryKey,
        queryFn: read,
        initialData: data,
        initialDataUpdatedAt: fetchedAt,
        staleTime: Infinity,
      });
      return { queryKey, read, stop: observer.subscribe(() => {}) };
    });
    const rpcKey = ["plugin-rpc", "usage", "getUsage"];
    const rpcRead = vi.fn(async () => "value");
    const rpc = new QueryObserver(queryClient, {
      ...taggedQueryOptions<string>(queryClient, rpcKey, {
        scope: pluginTagScope("usage"),
        tagsOf: () => ["usage"],
      }),
      queryKey: rpcKey,
      queryFn: ({ queryKey }) => runTaggedRead(queryClient, queryKey, rpcRead),
      staleTime: Infinity,
    });
    const stopRpc = rpc.subscribe(() => {});
    try {
      await vi.waitFor(() =>
        expect(rpc.getCurrentResult().isSuccess).toBe(true),
      );
      effects.handleConnected({ reconnected: false });
      expect(schedulePluginFrontendReconcile).not.toHaveBeenCalled();
      for (const { queryKey, read } of reads) {
        expect(read, JSON.stringify(queryKey)).not.toHaveBeenCalled();
        expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
      }
      expect(rpcRead).toHaveBeenCalledTimes(1);

      effects.handleConnected({
        reconnected: true,
        disconnectedAt: fetchedAt + 1,
      });
      expect(schedulePluginFrontendReconcile).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => {
        for (const { queryKey, read } of reads) {
          expect(read, JSON.stringify(queryKey)).toHaveBeenCalledTimes(1);
        }
        expect(rpcRead).toHaveBeenCalledTimes(2);
      });
    } finally {
      for (const { stop } of reads) stop();
      stopRpc();
      effects.dispose();
      queryClient.clear();
    }
  });

  it("recovers pre-connect reads that show the primary host offline", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const host = makeHost({ status: "disconnected" });
    const fetchedAt = Date.now() - 100;
    queryClient.setQueryData(hostsQueryKey(), [host], { updatedAt: fetchedAt });
    const providerKey = systemProvidersQueryKey();
    queryClient.setQueryData(providerKey, [], { updatedAt: fetchedAt });
    const optionsKey = systemExecutionOptionsQueryKey({
      environmentId: null,
      hostId: host.id,
      providerId: "codex",
    });
    queryClient.setQueryData(
      optionsKey,
      { models: [] },
      { updatedAt: fetchedAt },
    );
    const threadKey = threadQueryKey("thr_1");
    queryClient.setQueryData(
      threadKey,
      { id: "thr_1" },
      { updatedAt: fetchedAt },
    );

    effects.handleConnected({ reconnected: false });

    for (const queryKey of [
      hostsQueryKey(),
      providerKey,
      optionsKey,
      threadKey,
    ]) {
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    }
    effects.dispose();
    queryClient.clear();
  });

  it("retries failed active boot reads on the first connection", async () => {
    vi.mocked(schedulePluginFrontendReconcile).mockClear();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("server starting"))
      .mockResolvedValue("loaded");
    const observer = new QueryObserver(queryClient, {
      queryKey: systemConfigQueryKey(),
      queryFn: read,
    });
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().isError).toBe(true),
      );
      effects.handleConnected({ reconnected: false });
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data).toBe("loaded"),
      );
      expect(read).toHaveBeenCalledTimes(2);
      expect(schedulePluginFrontendReconcile).not.toHaveBeenCalled();
    } finally {
      stop();
      effects.dispose();
      queryClient.clear();
    }
  });

  it.each(["running", "starting", "failed"] as const)(
    "checks the in-flight plugin inventory when its initial read finishes as %s",
    async (result) => {
      vi.mocked(schedulePluginFrontendReconcile).mockClear();
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const queryKey = pluginShellSummaryQueryKey();
      const plugins = [
        makePluginShellSummary({
          status: result === "starting" ? "starting" : "running",
        }),
      ];
      const pending = createDeferredPromise<typeof plugins>();
      const read = vi.fn(() => pending.promise);
      const initialRead = queryClient.fetchQuery({ queryKey, queryFn: read });
      try {
        effects.handleConnected({ reconnected: false });
        expect(schedulePluginFrontendReconcile).not.toHaveBeenCalled();
        if (result === "failed") {
          pending.reject(new Error("server starting"));
          await expect(initialRead).rejects.toThrow("server starting");
        } else {
          pending.resolve(plugins);
          await initialRead;
        }
        expect(schedulePluginFrontendReconcile).toHaveBeenCalledTimes(
          result === "running" ? 0 : 1,
        );
        expect(read).toHaveBeenCalledTimes(1);
      } finally {
        effects.dispose();
        queryClient.clear();
      }
    },
  );
});

describe("ui preference realtime refresh", () => {
  it.each([true, false])(
    "refreshes ui preferences across visibility changes (visible: %s)",
    async (visible) => {
      const client = createAppQueryClient();
      const visibility = createFakeVisibility();
      const effects = createRealtimeCacheEffects({
        queryClient: client,
        visibility,
      });
      let value = 1;
      const { observer, stop } = observeUiPreferences(client, () => value);
      try {
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toBe(1),
        );
        visibility.setVisible(visible);
        value = 2;
        effects.handleChanged({
          type: "changed",
          entity: "system",
          changes: ["ui-preferences-changed"],
        });
        if (!visible) {
          expect(observer.getCurrentResult().data).toBe(1);
          visibility.setVisible(true);
        }
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toBe(2),
        );
      } finally {
        stop();
        effects.dispose();
        client.clear();
      }
    },
  );

  it("re-reads ui preferences after a reconnect but not on the first connect", async () => {
    const client = createAppQueryClient();
    const effects = createRealtimeCacheEffects({
      queryClient: client,
      visibility: createFakeVisibility(),
    });
    let value = 1;
    const { observer, stop } = observeUiPreferences(client, () => value);
    try {
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(1));
      value = 2;
      effects.handleConnected({ reconnected: false });
      await Promise.resolve();
      expect(observer.getCurrentResult().data).toBe(1);

      effects.handleConnected({
        reconnected: true,
        disconnectedAt: Date.now() - 1_000,
      });
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(2));
    } finally {
      stop();
      effects.dispose();
      client.clear();
    }
  });
});

const WORKING_TREE = { kind: "working-tree" } as const;

describe("resuming released watches", () => {
  it("refreshes only the data the released watches were keeping live", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    queryClient.setQueryData(threadQueryKey("thr_1"), {
      id: "thr_1",
      environmentId: "env-thread",
    });
    const observe = (
      queryKey: readonly unknown[],
      tagged?: { scope: string; tag: string },
    ) => {
      const queryFn = vi.fn(async () => "value");
      const observer = new QueryObserver(queryClient, {
        queryKey,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
        ...(tagged
          ? taggedQueryOptions<string>(queryClient, queryKey, {
              scope: tagged.scope,
              tagsOf: () => [tagged.tag],
            })
          : {}),
        queryFn: tagged
          ? ({ queryKey: key }) => runTaggedRead(queryClient, key, queryFn)
          : queryFn,
      });
      return { queryFn, stop: observer.subscribe(() => {}) };
    };
    const reads = {
      environment: observe(
        environmentFilePreviewQueryKey("env-1", "README.md", WORKING_TREE),
      ),
      threadEnvironment: observe(
        environmentFilePreviewQueryKey("env-thread", "README.md", WORKING_TREE),
      ),
      otherEnvironment: observe(
        environmentFilePreviewQueryKey("env-other", "README.md", WORKING_TREE),
      ),
      pluginRead: observe(["plugin-rpc", "usage", "getUsage"], {
        scope: pluginTagScope("usage"),
        tag: "usage",
      }),
    };
    try {
      await vi.advanceTimersByTimeAsync(0);
      for (const read of Object.values(reads)) read.queryFn.mockClear();

      effects.handleResumed({
        releasedTargets: [],
        wakeEpisode: 1,
      });
      await vi.advanceTimersByTimeAsync(500);
      for (const read of Object.values(reads))
        expect(read.queryFn).not.toHaveBeenCalled();

      effects.handleResumed({
        releasedTargets: [
          { kind: "environment-detail", environmentId: "env-1" },
          { kind: "thread-detail", threadId: "thr_1" },
          {
            kind: "plugin-read",
            pluginId: "usage",
            method: "getUsage",
            read: { input: null },
          },
          { kind: "thread-list" },
        ],
        wakeEpisode: 2,
      });
      await vi.advanceTimersByTimeAsync(500);

      expect(reads.environment.queryFn).toHaveBeenCalled();
      expect(reads.threadEnvironment.queryFn).toHaveBeenCalled();
      expect(reads.otherEnvironment.queryFn).not.toHaveBeenCalled();
      expect(reads.pluginRead.queryFn).toHaveBeenCalledTimes(1);
    } finally {
      for (const read of Object.values(reads)) read.stop();
      effects.dispose();
    }
  });
});

describe("catching up a plugin scope on wake", () => {
  it.each<{
    tags: string[] | null;
    order: "the visibility flush runs first" | "the socket's resume runs first";
  }>([
    { tags: null, order: "the visibility flush runs first" },
    { tags: null, order: "the socket's resume runs first" },
    { tags: ["usage"], order: "the visibility flush runs first" },
    { tags: ["usage"], order: "the socket's resume runs first" },
  ])(
    "reads each active plugin query once per wake for a hidden invalidation of tags $tags plus released plugin reads when $order, and still applies later server invalidations",
    async ({ tags, order }) => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();
      let resumeOnShow: (() => void) | null = null;
      const runResumeOnShow = () => {
        if (visibility.isDocumentVisible()) resumeOnShow?.();
      };
      if (order === "the socket's resume runs first") {
        visibility.subscribe(runResumeOnShow);
      }
      const { effects, queryClient } =
        createRealtimeEffectsTestContext(visibility);
      if (order === "the visibility flush runs first") {
        visibility.subscribe(runResumeOnShow);
      }
      const scope = pluginTagScope("usage");
      const queryFn = vi.fn(
        () =>
          new Promise<string>((resolve) =>
            setTimeout(() => resolve("usage"), 20),
          ),
      );
      const stops = [
        ["plugin-rpc", "usage", "getUsage"],
        ["plugin-rpc", "usage", "getLimits"],
      ].map((queryKey) =>
        new QueryObserver(queryClient, {
          queryKey,
          staleTime: Infinity,
          refetchOnWindowFocus: false,
          ...taggedQueryOptions<string>(queryClient, queryKey, {
            scope,
            tagsOf: () => ["usage"],
          }),
          queryFn: ({ queryKey: key }) =>
            runTaggedRead(queryClient, key, queryFn),
        }).subscribe(() => {}),
      );
      const usageRead = (method: string) =>
        ({
          kind: "plugin-read",
          pluginId: "usage",
          method,
          read: { input: null },
        }) as const;
      const usageChanged = {
        type: "changed",
        entity: "plugin",
        pluginId: "usage",
        tags,
      } as const;
      const wake = (
        releasedTargets: readonly RealtimeSubscriptionTarget[],
        wakeEpisode: number,
      ) => {
        resumeOnShow = () =>
          effects.handleResumed({ releasedTargets, wakeEpisode });
        visibility.setVisible(true);
        resumeOnShow = null;
      };
      try {
        await vi.advanceTimersByTimeAsync(100);
        queryFn.mockClear();

        visibility.setVisible(false);
        effects.handleChanged(usageChanged);
        wake([usageRead("getUsage"), usageRead("getLimits")], 1);
        await vi.advanceTimersByTimeAsync(500);
        expect(queryFn).toHaveBeenCalledTimes(2);

        effects.handleChanged(usageChanged);
        await vi.advanceTimersByTimeAsync(500);
        expect(queryFn).toHaveBeenCalledTimes(4);

        visibility.setVisible(false);
        wake([usageRead("getUsage")], 2);
        await vi.advanceTimersByTimeAsync(500);
        expect(queryFn).toHaveBeenCalledTimes(6);
      } finally {
        for (const stop of stops) stop();
        effects.dispose();
        vi.useRealTimers();
      }
    },
  );
});

describe("createRealtimeCacheEffects", () => {
  it.each(
    [
      threadStorageFilesQueryKey("thread-1"),
      threadStorageLocationQueryKey("thread-1"),
      threadStoragePathsQueryKey("thread-1"),
      threadStorageFilePreviewQueryKey("thread-1", "notes.md"),
    ].map((queryKey) => ({ queryKey })),
  )(
    "recovers a failed active $queryKey query when the host reconnects",
    async ({ queryKey }) => {
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const queryFn = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(new Error("Host is paused."))
        .mockResolvedValue("loaded");
      const observer = new QueryObserver(queryClient, {
        queryKey,
        queryFn,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
      });
      const unsubscribe = observer.subscribe(() => {});
      try {
        await vi.waitFor(() =>
          expect(observer.getCurrentResult().isError).toBe(true),
        );

        effects.handleChanged({
          type: "changed",
          entity: "host",
          id: "host-1",
          changes: ["host-disconnected"],
        });
        expect(queryFn).toHaveBeenCalledTimes(1);

        effects.handleChanged({
          type: "changed",
          entity: "host",
          id: "host-1",
          changes: ["host-connected"],
        });

        await vi.waitFor(() =>
          expect(observer.getCurrentResult().data).toBe("loaded"),
        );
        expect(observer.getCurrentResult().isError).toBe(false);
        expect(queryFn).toHaveBeenCalledTimes(2);
      } finally {
        unsubscribe();
        effects.dispose();
        queryClient.clear();
      }
    },
  );

  it("isolates project workspace caches between selected hosts", () => {
    expect(
      projectPathsQueryKey(
        "project-1",
        null,
        "host-a",
        "src",
        8,
        true,
        true,
        "main",
      ),
    ).not.toEqual(
      projectPathsQueryKey(
        "project-1",
        null,
        "host-b",
        "src",
        8,
        true,
        true,
        "main",
      ),
    );
    expect(
      projectCommandsQueryKey("project-1", "codex", null, "host-a"),
    ).not.toEqual(
      projectCommandsQueryKey("project-1", "codex", null, "host-b"),
    );
    expect(
      projectFilePreviewQueryKey("project-1", null, "host-a", "README.md"),
    ).not.toEqual(
      projectFilePreviewQueryKey("project-1", null, "host-b", "README.md"),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes only the server move status when a move changes", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const statusKey = serverMoveStatusQueryKey();
    const configKey = systemConfigQueryKey();
    queryClient.setQueryData(statusKey, { move: null, lastMove: null });
    queryClient.setQueryData(configKey, makeSystemConfig());

    effects.handleChanged({
      type: "changed",
      entity: "system",
      changes: ["server-move-changed"],
    });

    expect(queryClient.getQueryState(statusKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(configKey)?.isInvalidated).toBe(false);
    effects.dispose();
  });

  it("refreshes only the app update status when the launcher reports progress", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const statusKey = systemAppUpdateQueryKey();
    const configKey = systemConfigQueryKey();
    queryClient.setQueryData(statusKey, {});
    queryClient.setQueryData(configKey, makeSystemConfig());

    effects.handleChanged({
      type: "changed",
      entity: "system",
      changes: ["app-update-changed"],
    });

    expect(queryClient.getQueryState(statusKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(configKey)?.isInvalidated).toBe(false);
    effects.dispose();
  });

  it("invalidates the affected thread tabs when another client changes them", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const tabsKey = threadTabsQueryKey("thr_1");
    queryClient.setQueryData(tabsKey, { revision: 1, tabs: [] });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["tabs-changed"],
    });

    expect(queryClient.getQueryState(tabsKey)?.isInvalidated).toBe(true);
    effects.dispose();
  });

  it("keeps provider pickers cached on unrelated plugins-changed events", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const contributionsKey = pluginContributionsQueryKey();
    queryClient.setQueryData(contributionsKey, {
      threadActions: [],
      mentionProviders: [],
    });
    const commandsKey = projectCommandsQueryKey(
      "project-1",
      "codex",
      "environment-1",
      null,
    );
    queryClient.setQueryData(commandsKey, { commands: [] });
    const providersKey = systemProvidersQueryKey({ hostId: "host-1" });
    queryClient.setQueryData(providersKey, []);
    const executionOptionsKey = systemExecutionOptionsQueryKey({
      environmentId: "environment-1",
      hostId: "host-1",
      providerId: "codex",
    });
    queryClient.setQueryData(executionOptionsKey, {});
    const environmentProvidersKey = systemEnvironmentProvidersQueryKey();
    queryClient.setQueryData(environmentProvidersKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "system",
      changes: ["plugins-changed"],
    });

    expect(queryClient.getQueryState(contributionsKey)?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(commandsKey)?.isInvalidated).toBe(true);
    expect(
      queryClient.getQueryState(environmentProvidersKey)?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryState(providersKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(executionOptionsKey)?.isInvalidated).toBe(
      false,
    );
  });

  it("refreshes cached access configuration when an installed plugin is disabled", async () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const key = systemConfigQueryKey();
    const initial = {
      serverAccess: {
        providers: [{ id: "relay", availability: { status: "available" } }],
      },
    };
    const removed = { serverAccess: { providers: [] } };
    queryClient.setQueryData(key, initial);
    const observer = new QueryObserver(queryClient, {
      queryKey: key,
      queryFn: async () => removed,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      effects.handleChanged({
        type: "changed",
        entity: "system",
        changes: ["plugins-changed"],
      });
      await vi.waitFor(() =>
        expect(queryClient.getQueryData(key)).toEqual(removed),
      );
    } finally {
      unsubscribe();
      effects.dispose();
    }
  });

  it("invalidates provider pickers on provider registration changes", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const providersKey = systemProvidersQueryKey({ hostId: "host-1" });
    queryClient.setQueryData(providersKey, []);
    const executionOptionsKey = systemExecutionOptionsQueryKey({
      environmentId: "environment-1",
      hostId: "host-1",
      providerId: "codex",
    });
    queryClient.setQueryData(executionOptionsKey, {});

    effects.handleChanged({
      type: "changed",
      entity: "system",
      changes: ["provider-registrations-changed"],
    });

    expect(queryClient.getQueryState(providersKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(executionOptionsKey)?.isInvalidated).toBe(
      true,
    );
  });

  describe("host-scoped execution options", () => {
    function seedExecutionOptions(
      queryClient: QueryClient,
      primaryHostId: string | null,
    ) {
      queryClient.setQueryData(
        systemConfigQueryKey(),
        makeSystemConfig({ primaryHostId }),
      );
      for (const [id, hostId] of [
        ["env-a", "host-a"],
        ["env-b", "host-b"],
      ]) {
        queryClient.setQueryData(
          environmentQueryKey(id),
          makeEnvironment({ id, hostId }),
        );
      }
      const keys = Object.entries({
        hostA: { environmentId: null, hostId: "host-a" },
        hostB: { environmentId: null, hostId: "host-b" },
        envHostA: { environmentId: "env-a", hostId: null },
        envHostB: { environmentId: "env-b", hostId: null },
        envUnknown: { environmentId: "env-unknown", hostId: null },
        primary: { environmentId: null, hostId: null },
      }).map(
        ([name, routing]) =>
          [
            name,
            systemExecutionOptionsQueryKey({ ...routing, providerId: "codex" }),
          ] as const,
      );
      for (const [, queryKey] of keys) {
        queryClient.setQueryData(queryKey, {});
      }
      return () =>
        keys
          .filter(
            ([, queryKey]) =>
              queryClient.getQueryState(queryKey)?.isInvalidated,
          )
          .map(([name]) => name)
          .sort();
    }

    it.each([
      {
        id: "host-a",
        primaryHostId: "host-a",
        expected: ["envHostA", "envUnknown", "hostA", "primary"],
      },
      {
        id: "host-a",
        primaryHostId: "host-b",
        expected: ["envHostA", "envUnknown", "hostA"],
      },
      {
        id: "host-a",
        primaryHostId: null,
        expected: ["envHostA", "envUnknown", "hostA", "primary"],
      },
      {
        id: undefined,
        primaryHostId: "host-b",
        expected: [
          "envHostA",
          "envHostB",
          "envUnknown",
          "hostA",
          "hostB",
          "primary",
        ],
      },
    ])(
      "refreshes only matching catalogs on a catalog push from $id while the primary host is $primaryHostId",
      ({ id, primaryHostId, expected }) => {
        const { effects, queryClient } = createRealtimeEffectsTestContext();
        const invalidated = seedExecutionOptions(queryClient, primaryHostId);

        effects.handleChanged({
          type: "changed",
          entity: "host",
          ...(id === undefined ? {} : { id }),
          changes: ["provider-model-catalog-changed"],
        });

        expect(invalidated()).toEqual(expected);
        effects.dispose();
      },
    );

    it("refreshes hosts and providers but not catalogs when a host disconnects", () => {
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const invalidated = seedExecutionOptions(queryClient, "host-a");
      const providersKey = systemProvidersQueryKey({ hostId: "host-a" });
      queryClient.setQueryData(hostsQueryKey(), []);
      queryClient.setQueryData(providersKey, []);

      effects.handleChanged({
        type: "changed",
        entity: "host",
        id: "host-a",
        changes: ["host-disconnected"],
      });

      expect(queryClient.getQueryState(hostsQueryKey())?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(providersKey)?.isInvalidated).toBe(true);
      expect(invalidated()).toEqual([]);
      effects.dispose();
    });

    it("refetches the pushed host's provider CLI status, providers and models", () => {
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const invalidatedCatalogs = seedExecutionOptions(queryClient, "host-b");
      const hostAKey = hostProviderCliStatusQueryKey("host-a");
      const hostBKey = hostProviderCliStatusQueryKey("host-b");
      const providersKey = systemProvidersQueryKey({ hostId: "host-a" });
      queryClient.setQueryData(hostAKey, {});
      queryClient.setQueryData(hostBKey, {});
      queryClient.setQueryData(providersKey, []);

      effects.handleChanged({
        type: "changed",
        entity: "host",
        id: "host-a",
        changes: ["provider-cli-status-changed"],
      });

      expect(queryClient.getQueryState(hostAKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(hostBKey)?.isInvalidated).toBe(false);
      expect(queryClient.getQueryState(providersKey)?.isInvalidated).toBe(true);
      expect(invalidatedCatalogs()).toEqual([
        "envHostA",
        "envUnknown",
        "hostA",
      ]);
      effects.dispose();
    });
  });

  it("invalidates timelines when config changes provider event visibility", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const configKey = systemConfigQueryKey();
    const timelineKey = threadTimelineQueryKey("thr_1");
    const summaryKey = threadTimelineTurnSummaryDetailsQueryKey({
      itemId: null,
      threadId: "thr_1",
      turnId: "turn_1",
      sourceSeqStart: 1,
      sourceSeqEnd: 2,
    });
    queryClient.setQueryData(configKey, makeSystemConfig());
    queryClient.setQueryData(timelineKey, {});
    queryClient.setQueryData(summaryKey, {});

    const environmentKeys = [null, "project-a", "project-b"].map((projectId) =>
      machineEnvironmentQueryKey(projectId),
    );
    for (const key of environmentKeys) queryClient.setQueryData(key, {});

    effects.handleChanged({
      type: "changed",
      entity: "system",
      changes: ["config-changed"],
    });

    expect(queryClient.getQueryState(configKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(summaryKey)?.isInvalidated).toBe(true);
    for (const key of environmentKeys)
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    effects.dispose();
  });

  it.each(PROJECT_PROMPT_HISTORY_THREAD_CHANGES)(
    "invalidates all cached project prompt histories for %s thread events",
    (change) => {
      vi.useFakeTimers();
      const {
        effects,
        firstProjectHistoryKey,
        queryClient,
        secondProjectHistoryKey,
      } = createRealtimeEffectsTestContext();

      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        changes: [change],
      });

      expect(
        queryClient.getQueryState(firstProjectHistoryKey)?.isInvalidated,
      ).not.toBe(true);
      expect(
        queryClient.getQueryState(secondProjectHistoryKey)?.isInvalidated,
      ).not.toBe(true);

      vi.advanceTimersByTime(50);

      expect(
        queryClient.getQueryState(firstProjectHistoryKey)?.isInvalidated,
      ).toBe(true);
      expect(
        queryClient.getQueryState(secondProjectHistoryKey)?.isInvalidated,
      ).toBe(true);

      effects.dispose();
    },
  );

  it("uses thread project metadata to invalidate only the affected project prompt history", () => {
    vi.useFakeTimers();
    const {
      effects,
      firstProjectHistoryKey,
      queryClient,
      secondProjectHistoryKey,
    } = createRealtimeEffectsTestContext();

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["thread-created"],
    });

    vi.advanceTimersByTime(50);

    expect(
      queryClient.getQueryState(firstProjectHistoryKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(secondProjectHistoryKey)?.isInvalidated,
    ).not.toBe(true);

    effects.dispose();
  });

  it("uses thread project metadata to invalidate affected project and global thread lists", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const firstProjectArchivedThreadListKey = archivedThreadsListQueryKey({
      projectId: "project-1",
    });
    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });
    const globalActiveThreadListKey = threadListQueryKey({
      archived: false,
    });
    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(firstProjectArchivedThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);
    queryClient.setQueryData(globalActiveThreadListKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["title-changed"],
    });

    vi.advanceTimersByTime(50);

    expect(
      queryClient.getQueryState(firstProjectThreadListKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(firstProjectArchivedThreadListKey)
        ?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(globalActiveThreadListKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(secondProjectThreadListKey)?.isInvalidated,
    ).not.toBe(true);

    effects.dispose();
  });

  it("invalidates cached thread search results only once a turn completes, not on every appended batch", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });
    queryClient.setQueryData(threadSearchKey, {
      active: { results: [], total: 0 },
      archived: { results: [], total: 0 },
    });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { eventTypes: ["item/completed"], projectId: "project-1" },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(threadSearchKey)?.isInvalidated).toBe(
      false,
    );

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: {
        eventTypes: ["item/completed", "turn/completed"],
        projectId: "project-1",
      },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(threadSearchKey)?.isInvalidated).toBe(
      true,
    );

    effects.dispose();
  });

  it("refreshes an open search once per flush without aborting the request in flight, then once it settles", async () => {
    vi.useFakeTimers();
    const visibility = createFakeVisibility();
    const { effects, queryClient } =
      createRealtimeEffectsTestContext(visibility);
    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });
    const signals: AbortSignal[] = [];
    const resolveFetches: Array<(value: unknown) => void> = [];
    const searchQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise((resolve) => {
        resolveFetches.push(resolve);
      });
    });
    const searchObserver = new QueryObserver(queryClient, {
      queryKey: threadSearchKey,
      queryFn: searchQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeSearch = searchObserver.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    visibility.setVisible(false);
    for (const threadId of ["thr_1", "thr_2"]) {
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: threadId,
        metadata: { eventTypes: ["turn/completed"], projectId: "project-1" },
        changes: ["events-appended"],
      });
    }
    visibility.setVisible(true);
    await vi.advanceTimersByTimeAsync(0);

    const searchInvalidations = invalidateSpy.mock.calls.filter(
      ([filters]) =>
        JSON.stringify(filters?.queryKey) ===
        JSON.stringify([threadSearchKey[0]]),
    );
    expect(searchInvalidations).toHaveLength(1);
    expect(searchInvalidations[0]?.[1]).toEqual({ cancelRefetch: false });
    expect(signals[0]?.aborted).toBe(false);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);

    resolveFetches[0]?.({
      active: { results: [], total: 0 },
      archived: { results: [], total: 0 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);

    resolveFetches[1]?.({
      active: { results: [], total: 0 },
      archived: { results: [], total: 0 },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);

    invalidateSpy.mockRestore();
    unsubscribeSearch();
    effects.dispose();
  });

  it("refetches an in-flight search once it settles after a status change instead of aborting it", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });
    const idleResponse = {
      active: { results: [{ id: "thr_1", status: "idle" }], total: 1 },
      archived: { results: [], total: 0 },
    };
    const activeResponse = {
      active: { results: [{ id: "thr_1", status: "active" }], total: 1 },
      archived: { results: [], total: 0 },
    };
    queryClient.setQueryData(threadSearchKey, idleResponse);
    const signals: AbortSignal[] = [];
    const resolveFetches: Array<(value: unknown) => void> = [];
    const searchQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise((resolve) => {
        resolveFetches.push(resolve);
      });
    });
    const searchObserver = new QueryObserver(queryClient, {
      queryKey: threadSearchKey,
      queryFn: searchQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeSearch = searchObserver.subscribe(() => {});
    void searchObserver.refetch();
    await vi.advanceTimersByTimeAsync(0);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: {
        projectId: "project-1",
        statusChange: {
          statusChangedAt: 200,
          activity: NO_THREAD_ACTIVITY,
          latestAttentionAt: 100,
          runtime: {
            displayStatus: "active",
            failure: null,
          },
          status: "active",
          updatedAt: 200,
        },
      },
      changes: ["status-changed"],
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(signals[0]?.aborted).toBe(false);
    expect(searchQueryFn).toHaveBeenCalledTimes(1);

    resolveFetches[0]?.(idleResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(threadSearchKey)).toEqual(idleResponse);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(false);

    resolveFetches[1]?.(activeResponse);
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(threadSearchKey)).toEqual(activeResponse);
    expect(queryClient.getQueryState(threadSearchKey)?.isInvalidated).toBe(
      false,
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(searchQueryFn).toHaveBeenCalledTimes(2);

    unsubscribeSearch();
    effects.dispose();
  });

  it.each([
    { cachedSequence: 1, isBehind: true },
    { cachedSequence: 2, isBehind: false },
    { cachedSequence: 3, isBehind: false },
  ])(
    "compares unviewed timeline sequence $cachedSequence with the notified sequence and leaves the viewed one to pushes",
    async ({ cachedSequence, isBehind }) => {
      vi.useFakeTimers();
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const viewedTimelineKey = threadTimelineQueryKey("thr_viewed");
      const unviewedTimelineKey = threadTimelineQueryKey("thr_unviewed");
      queryClient.setQueryData(unviewedTimelineKey, {
        rows: [],
        maxSeq: cachedSequence,
      });
      const viewedTimelineQueryFn = vi.fn(async () => ({
        rows: [],
        maxSeq: 2,
      }));
      const viewedObserver = new QueryObserver(queryClient, {
        queryKey: viewedTimelineKey,
        queryFn: viewedTimelineQueryFn,
        staleTime: Infinity,
      });
      const unsubscribeViewed = viewedObserver.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(0);
      viewedTimelineQueryFn.mockClear();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

      for (const threadId of ["thr_viewed", "thr_unviewed"]) {
        effects.handleChanged({
          type: "changed",
          entity: "thread",
          id: threadId,
          metadata: {
            eventTypes: ["item/completed"],
            projectId: "project-1",
            timelineSequence: 2,
          },
          changes: ["events-appended"],
        });
      }
      await vi.advanceTimersByTimeAsync(50);

      expect(
        queryClient.getQueryState(unviewedTimelineKey)?.isInvalidated,
      ).toBe(true);
      expect(hasThreadTimelineUnseenEvents(queryClient, "thr_unviewed")).toBe(
        isBehind,
      );
      expect(hasThreadTimelineUnseenEvents(queryClient, "thr_viewed")).toBe(
        false,
      );
      const unviewedInvalidations = invalidateSpy.mock.calls.filter(
        ([filters]) =>
          JSON.stringify(filters?.queryKey) ===
          JSON.stringify(threadTimelineQueryKeyPrefix("thr_unviewed")),
      );
      expect(unviewedInvalidations).toHaveLength(1);
      expect(unviewedInvalidations[0]?.[0]?.refetchType).toBe("none");
      const viewedInvalidations = invalidateSpy.mock.calls.filter(
        ([filters]) =>
          JSON.stringify(filters?.queryKey) ===
          JSON.stringify(threadTimelineQueryKeyPrefix("thr_viewed")),
      );
      expect(viewedInvalidations).toHaveLength(0);
      expect(viewedTimelineQueryFn).not.toHaveBeenCalled();

      invalidateSpy.mockRestore();
      unsubscribeViewed();
      effects.dispose();
    },
  );

  it("refreshes only the conversation outline at turn completion", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadId = "thr_outline";
    const timelineKey = threadTimelineQueryKey(threadId);
    const outlineKey = threadConversationOutlineQueryKey(threadId, "user");
    const timelineQueryFn = vi.fn(async () => ({ rows: [] }));
    const outlineQueryFn = vi.fn(async () => ({ items: [], maxSeq: 1 }));
    const timelineObserver = new QueryObserver(queryClient, {
      queryKey: timelineKey,
      queryFn: timelineQueryFn,
      staleTime: Infinity,
    });
    const outlineObserver = new QueryObserver(queryClient, {
      queryKey: outlineKey,
      queryFn: outlineQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeTimeline = timelineObserver.subscribe(() => {});
    const unsubscribeOutline = outlineObserver.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    timelineQueryFn.mockClear();
    outlineQueryFn.mockClear();

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: threadId,
      metadata: {
        eventTypes: ["item/agentMessage/delta"],
        projectId: "project-1",
      },
      changes: ["events-appended"],
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(timelineQueryFn).not.toHaveBeenCalled();
    expect(outlineQueryFn).not.toHaveBeenCalled();

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: threadId,
      metadata: {
        eventTypes: ["item/completed", "turn/completed"],
        projectId: "project-1",
      },
      changes: ["events-appended"],
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(timelineQueryFn).not.toHaveBeenCalled();
    expect(outlineQueryFn).toHaveBeenCalledTimes(1);

    unsubscribeOutline();
    unsubscribeTimeline();
    effects.dispose();
  });

  it("marks archived thread lists stale without refetching them for row changes", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const activeListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const archivedListKey = archivedThreadsListQueryKey({
      projectId: "project-1",
    });
    const globalArchivedListKey = archivedThreadsListQueryKey({});
    const activeListQueryFn = vi.fn(async () => []);
    const archivedListQueryFn = vi.fn(async () => []);
    const globalArchivedListQueryFn = vi.fn(async () => []);
    const observers = [
      new QueryObserver(queryClient, {
        queryKey: activeListKey,
        queryFn: activeListQueryFn,
        staleTime: Infinity,
      }),
      new QueryObserver(queryClient, {
        queryKey: archivedListKey,
        queryFn: archivedListQueryFn,
        staleTime: Infinity,
      }),
      new QueryObserver(queryClient, {
        queryKey: globalArchivedListKey,
        queryFn: globalArchivedListQueryFn,
        staleTime: Infinity,
      }),
    ];
    const unsubscribers = observers.map((observer) =>
      observer.subscribe(() => {}),
    );
    await vi.advanceTimersByTimeAsync(0);
    activeListQueryFn.mockClear();
    archivedListQueryFn.mockClear();
    globalArchivedListQueryFn.mockClear();

    for (const change of [
      "status-changed",
      "title-changed",
      "read-state-changed",
    ] as const) {
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        metadata: { projectId: "project-1" },
        changes: [change],
      });
      await vi.advanceTimersByTimeAsync(1_000);
    }

    expect(activeListQueryFn).toHaveBeenCalledTimes(3);
    expect(archivedListQueryFn).not.toHaveBeenCalled();
    expect(globalArchivedListQueryFn).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(archivedListKey)?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(globalArchivedListKey)?.isInvalidated,
    ).toBe(true);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["archived-changed"],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(archivedListQueryFn).toHaveBeenCalledTimes(1);
    expect(globalArchivedListQueryFn).toHaveBeenCalledTimes(1);

    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
    effects.dispose();
  });

  it("invalidates cached thread search results when environment metadata changes", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "branch-label",
    });
    queryClient.setQueryData(threadSearchKey, {
      active: { results: [], total: 0 },
      archived: { results: [], total: 0 },
    });

    effects.handleChanged({
      type: "changed",
      entity: "environment",
      id: "env_1",
      changes: ["metadata-changed"],
    });
    vi.advanceTimersByTime(250);

    expect(queryClient.getQueryState(threadSearchKey)?.isInvalidated).toBe(
      true,
    );

    effects.dispose();
  });

  it("refreshes the sidebar threads in an environment when the environment's status changes", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const sidebarNavigationKey = sidebarNavigationQueryKey();
    queryClient.setQueryData<CachedSidebarNavigationFixture>(
      sidebarNavigationKey,
      {
        projects: [
          {
            threads: [
              {
                environmentId: "env_1",
                hasPendingInteraction: false,
                id: "thr_1",
              },
            ],
          },
        ],
        personalProject: { threads: [] },
      },
    );

    effects.handleChanged({
      type: "changed",
      entity: "environment",
      id: "env_1",
      changes: ["status-changed"],
    });
    vi.advanceTimersByTime(250);

    expect(queryClient.getQueryState(sidebarNavigationKey)?.isInvalidated).toBe(
      true,
    );

    effects.dispose();
  });

  it("falls back to invalidating all cached thread lists when a thread list event has no project metadata", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });
    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["title-changed"],
    });

    vi.advanceTimersByTime(50);

    expect(
      queryClient.getQueryState(firstProjectThreadListKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(secondProjectThreadListKey)?.isInvalidated,
    ).toBe(true);

    effects.dispose();
  });

  it.each(NON_PROJECT_PROMPT_HISTORY_THREAD_CHANGES)(
    "does not invalidate cached project prompt histories for %s thread events",
    (change) => {
      vi.useFakeTimers();
      const {
        effects,
        firstProjectHistoryKey,
        queryClient,
        secondProjectHistoryKey,
      } = createRealtimeEffectsTestContext();

      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        changes: [change],
      });

      vi.advanceTimersByTime(50);

      expect(
        queryClient.getQueryState(firstProjectHistoryKey)?.isInvalidated,
      ).not.toBe(true);
      expect(
        queryClient.getQueryState(secondProjectHistoryKey)?.isInvalidated,
      ).not.toBe(true);

      effects.dispose();
    },
  );

  it.each(["project-1", undefined])(
    "refreshes observed read state without reloading thread detail (project: %s)",
    async (projectId) => {
      vi.useFakeTimers();
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const threadKey = threadQueryKey("thr_1");
      const threadListKey = threadListQueryKey({
        archived: false,
        projectId: "project-1",
      });
      const sidebarNavigationKey = sidebarNavigationQueryKey();
      let lastReadAt = 200;
      const threadListData = () => [{ id: "thr_1", lastReadAt }];
      const sidebarNavigationData = () => ({
        projects: [{ threads: threadListData() }],
        personalProject: { threads: [] },
      });
      queryClient.setQueryData(threadKey, { id: "thr_1" });
      queryClient.setQueryData(threadListKey, threadListData());
      queryClient.setQueryData(sidebarNavigationKey, sidebarNavigationData());
      const threadQueryFn = vi.fn(async () => null);
      const threadListQueryFn = vi.fn(async () => threadListData());
      const sidebarNavigationQueryFn = vi.fn(async () =>
        sidebarNavigationData(),
      );
      const threadObserver = new QueryObserver(queryClient, {
        queryKey: threadKey,
        queryFn: threadQueryFn,
        staleTime: Infinity,
      });
      const threadListObserver = new QueryObserver(queryClient, {
        queryKey: threadListKey,
        queryFn: threadListQueryFn,
        staleTime: Infinity,
      });
      const sidebarNavigationObserver = new QueryObserver(queryClient, {
        queryKey: sidebarNavigationKey,
        queryFn: sidebarNavigationQueryFn,
        staleTime: Infinity,
      });
      const unsubscribeThread = threadObserver.subscribe(() => {});
      const unsubscribeThreadList = threadListObserver.subscribe(() => {});
      const unsubscribeSidebarNavigation = sidebarNavigationObserver.subscribe(
        () => {},
      );
      threadQueryFn.mockClear();
      threadListQueryFn.mockClear();
      sidebarNavigationQueryFn.mockClear();

      try {
        for (const nextLastReadAt of [0, 300]) {
          lastReadAt = nextLastReadAt;
          effects.handleChanged({
            type: "changed",
            entity: "thread",
            id: "thr_1",
            metadata: { projectId },
            changes: ["read-state-changed"],
          });
          await vi.advanceTimersByTimeAsync(1_000);

          expect(threadListObserver.getCurrentResult().data).toEqual([
            { id: "thr_1", lastReadAt: nextLastReadAt },
          ]);
          expect(sidebarNavigationObserver.getCurrentResult().data).toEqual({
            projects: [
              { threads: [{ id: "thr_1", lastReadAt: nextLastReadAt }] },
            ],
            personalProject: { threads: [] },
          });
          expect(threadQueryFn).not.toHaveBeenCalled();
          expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(
            true,
          );
        }
        expect(threadListQueryFn).toHaveBeenCalledTimes(2);
        expect(sidebarNavigationQueryFn).toHaveBeenCalledTimes(2);
      } finally {
        unsubscribeThread();
        unsubscribeThreadList();
        unsubscribeSidebarNavigation();
        effects.dispose();
        queryClient.clear();
      }
    },
  );

  it("refetches only the changed thread's storage queries on a storage change", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const observeStoragePreview = (threadId: string) => {
      const queryKey = threadStorageFilePreviewQueryKey(threadId, "notes.md");
      queryClient.setQueryData(threadQueryKey(threadId), {
        id: threadId,
        environmentId: "env-1",
      });
      queryClient.setQueryData(queryKey, { content: "old" });
      const queryFn = vi.fn(async () => ({ content: "new" }));
      const unsubscribe = new QueryObserver(queryClient, {
        queryKey,
        queryFn,
        staleTime: Infinity,
      }).subscribe(() => {});
      queryFn.mockClear();
      return { queryFn, queryKey, unsubscribe };
    };
    const changed = observeStoragePreview("thr_1");
    const sibling = observeStoragePreview("thr_2");

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["storage-changed"],
    });
    await vi.advanceTimersByTimeAsync(250);

    expect(changed.queryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(changed.queryKey)).toEqual({
      content: "new",
    });
    expect(sibling.queryFn).not.toHaveBeenCalled();

    changed.unsubscribe();
    sibling.unsubscribe();
    effects.dispose();
  });

  it("refetches active thread storage preview queries when a thread environment changes", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const storagePreviewKey = threadStorageFilePreviewQueryKey(
      "thr_1",
      "notes.md",
    );
    const initialStoragePreview = {
      kind: "text",
      content: "old",
      mimeType: "text/plain",
      path: "notes.md",
      url: "/old",
    };
    const nextStoragePreview = {
      kind: "text",
      content: "new",
      mimeType: "text/plain",
      path: "notes.md",
      url: "/new",
    };
    queryClient.setQueryData(storagePreviewKey, initialStoragePreview);
    const storagePreviewQueryFn = vi.fn(async () => nextStoragePreview);
    const storagePreviewObserver = new QueryObserver(queryClient, {
      queryKey: storagePreviewKey,
      queryFn: storagePreviewQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeStoragePreview = storagePreviewObserver.subscribe(
      () => {},
    );
    storagePreviewQueryFn.mockClear();

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["environment-changed"],
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(storagePreviewQueryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(storagePreviewKey)).toEqual(
      nextStoragePreview,
    );

    unsubscribeStoragePreview();
    effects.dispose();
  });

  it("refetches active thread default execution options when a thread environment changes", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const defaultOptionsKey = threadDefaultExecutionOptionsQueryKey("thr_1");
    const initialDefaults = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    const nextDefaults = {
      model: "gpt-5.5",
      permissionMode: "accept-edits",
      reasoningLevel: "high",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    queryClient.setQueryData(defaultOptionsKey, initialDefaults);
    const defaultOptionsQueryFn = vi.fn(async () => nextDefaults);
    const defaultOptionsObserver = new QueryObserver(queryClient, {
      queryKey: defaultOptionsKey,
      queryFn: defaultOptionsQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeDefaultOptions = defaultOptionsObserver.subscribe(
      () => {},
    );
    defaultOptionsQueryFn.mockClear();

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["environment-changed"],
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(defaultOptionsQueryFn).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(defaultOptionsKey)).toEqual(nextDefaults);

    unsubscribeDefaultOptions();
    effects.dispose();
  });

  it("refreshes execution defaults on accepted turns and supersedes an older read", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const key = threadDefaultExecutionOptionsQueryKey("thr_1");
    const signals: AbortSignal[] = [];
    const pending: Array<(value: { serviceTier: string }) => void> = [];
    const queryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise<{ serviceTier: string }>((resolve) =>
        pending.push(resolve),
      );
    });
    const observer = new QueryObserver(queryClient, { queryKey: key, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
      metadata: { eventTypes: ["item/agentMessage/delta"] },
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
      metadata: { eventTypes: ["client/turn/requested"] },
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(signals[0]?.aborted).toBe(true);
    expect(queryFn).toHaveBeenCalledTimes(2);
    pending[1]?.({ serviceTier: "default" });
    await vi.advanceTimersByTimeAsync(0);
    pending[0]?.({ serviceTier: "fast" });
    await vi.advanceTimersByTimeAsync(0);
    expect(queryClient.getQueryData(key)).toEqual({ serviceTier: "default" });
    unsubscribe();
    effects.dispose();
  });

  it("keeps timeline invalidations debounced when status-changed rides the same publish", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(timelineKey, {
      rows: [],
      timelinePage: {
        topLevelLimit: 100,
        returnedOlderTopLevelRowCount: 0,
        olderCursor: null,
        historySnapshot: "snapshot-1",
        olderRowsSourceSeqEnd: null,
      },
    });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["events-appended", "queue-changed", "status-changed"],
    });

    expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).not.toBe(
      true,
    );

    vi.advanceTimersByTime(50);
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);

    effects.dispose();
  });

  it("leaves another thread's buffered invalidations debounced when a status flip flushes", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const streamingTimelineKey = threadTimelineQueryKey("thr_streaming");
    const flippedThreadKey = threadQueryKey("thr_flipped");
    queryClient.setQueryData(flippedThreadKey, { id: "thr_flipped" });
    queryClient.setQueryData(streamingTimelineKey, {
      rows: [],
      timelinePage: {
        topLevelLimit: 100,
        returnedOlderTopLevelRowCount: 0,
        olderCursor: null,
        historySnapshot: "snapshot-1",
        olderRowsSourceSeqEnd: null,
      },
    });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_streaming",
      metadata: { eventTypes: ["item/agentMessage/delta"] },
      changes: ["events-appended"],
    });
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_flipped",
      changes: ["status-changed"],
    });

    expect(queryClient.getQueryState(flippedThreadKey)?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(streamingTimelineKey)?.isInvalidated,
    ).not.toBe(true);

    vi.advanceTimersByTime(50);
    expect(queryClient.getQueryState(streamingTimelineKey)?.isInvalidated).toBe(
      true,
    );

    effects.dispose();
  });

  it("applies an id-less immediate change with undefined metadata like the global flush path", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const projectAListKey = threadListQueryKey({
      archived: false,
      projectId: "project-a",
    });
    const projectBListKey = threadListQueryKey({
      archived: false,
      projectId: "project-b",
    });
    queryClient.setQueryData(projectAListKey, []);
    queryClient.setQueryData(projectBListKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      metadata: { projectId: "project-a" },
      changes: ["status-changed"],
    });

    expect(queryClient.getQueryState(projectAListKey)?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(projectBListKey)?.isInvalidated).toBe(
      true,
    );

    effects.dispose();
  });

  it("reloads the opened details of a thread's turns when a background task of the thread settles, since its row lies in a turn that ended before", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const details = (threadId: string) =>
      threadTimelineTurnSummaryDetailsQueryKey({
        itemId: null,
        threadId,
        turnId: "turn_1",
        sourceSeqStart: 1,
        sourceSeqEnd: 5,
      });
    queryClient.setQueryData(details("thr_1"), { rows: [] });
    queryClient.setQueryData(details("thr_2"), { rows: [] });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { eventTypes: ["item/backgroundTask/progress"] },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);
    expect(queryClient.getQueryState(details("thr_1"))?.isInvalidated).not.toBe(
      true,
    );

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { eventTypes: ["item/backgroundTask/completed"] },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);
    expect(queryClient.getQueryState(details("thr_1"))?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(details("thr_2"))?.isInvalidated).not.toBe(
      true,
    );

    effects.dispose();
  });

  it("invalidates timeline but not thread detail or prompt history for non-turn-request events", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");
    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    const turnDetailsKey = threadTimelineTurnSummaryDetailsQueryKey({
      itemId: null,
      threadId: "thr_1",
      turnId: "turn_1",
      sourceSeqStart: 1,
      sourceSeqEnd: 5,
    });
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(promptHistoryKey, []);
    queryClient.setQueryData(turnDetailsKey, { rows: [] });
    queryClient.setQueryData(timelineKey, {
      rows: [],
      timelinePage: {
        topLevelLimit: 100,
        returnedOlderTopLevelRowCount: 0,
        olderCursor: null,
        historySnapshot: "snapshot-1",
        olderRowsSourceSeqEnd: null,
      },
    });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { eventTypes: ["system/error"], projectId: "project-1" },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(threadKey)?.isInvalidated).not.toBe(true);
    expect(queryClient.getQueryState(promptHistoryKey)?.isInvalidated).not.toBe(
      true,
    );
    expect(queryClient.getQueryState(turnDetailsKey)?.isInvalidated).not.toBe(
      true,
    );

    effects.dispose();
  });

  it("invalidates thread detail when background activity starts or settles", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadKey = threadQueryKey("thr_1");
    queryClient.setQueryData(threadKey, {
      activeBackgroundAgentCount: 0,
      id: "thr_1",
    });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: {
        backgroundActivityChanged: true,
        eventTypes: ["item/started"],
        projectId: "project-1",
      },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);

    queryClient.setQueryData(threadKey, {
      activeBackgroundAgentCount: 1,
      id: "thr_1",
    });
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: {
        backgroundActivityChanged: true,
        eventTypes: ["item/completed"],
        projectId: "project-1",
      },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);

    effects.dispose();
  });

  it("leaves an active timeline read to pushed deltas through a stream and its completion", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const timelineKey = threadTimelineQueryKey("thr_1");
    const signals: AbortSignal[] = [];
    const timelineQueryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise(() => {});
    });
    const timelineObserver = new QueryObserver(queryClient, {
      queryKey: timelineKey,
      queryFn: timelineQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeTimeline = timelineObserver.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);

    for (const eventTypes of [
      ["item/agentMessage/delta"],
      ["system/error"],
      ["turn/completed"],
    ] as const) {
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        metadata: { eventTypes, projectId: "project-1" },
        changes: ["events-appended"],
      });
      await vi.advanceTimersByTimeAsync(1_500);
    }

    expect(timelineQueryFn).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    unsubscribeTimeline();
    effects.dispose();
  });

  it("invalidates thread prompt history when a batched appended event includes a turn request", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    queryClient.setQueryData(promptHistoryKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { eventTypes: ["client/turn/requested"] },
      changes: ["events-appended"],
    });
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { eventTypes: ["system/error"] },
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(promptHistoryKey)?.isInvalidated).toBe(
      true,
    );

    effects.dispose();
  });

  it("invalidates queued messages and prompt history but not thread detail for queue changes", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadKey = threadQueryKey("thr_1");
    const queuedMessagesKey = threadQueuedMessagesQueryKey("thr_1");
    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(queuedMessagesKey, []);
    queryClient.setQueryData(promptHistoryKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["queue-changed"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(queuedMessagesKey)?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(promptHistoryKey)?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryState(threadKey)?.isInvalidated).not.toBe(true);

    effects.dispose();
  });

  it("refreshes a failed thread's detail on queue changes so a queued retry hides Retry", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadKey = threadQueryKey("thr_failed");
    queryClient.setQueryData(threadKey, { id: "thr_failed", status: "error" });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_failed",
      metadata: { projectId: "project-1" },
      changes: ["queue-changed"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);

    effects.dispose();
  });

  it("uses thread project metadata to refresh only affected project thread lists for read-state changes", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });
    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);
    const firstProjectThreadListQueryFn = vi.fn(async () => []);
    const secondProjectThreadListQueryFn = vi.fn(async () => []);
    const firstProjectThreadListObserver = new QueryObserver(queryClient, {
      queryKey: firstProjectThreadListKey,
      queryFn: firstProjectThreadListQueryFn,
      staleTime: Infinity,
    });
    const secondProjectThreadListObserver = new QueryObserver(queryClient, {
      queryKey: secondProjectThreadListKey,
      queryFn: secondProjectThreadListQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeFirstProjectThreadList =
      firstProjectThreadListObserver.subscribe(() => {});
    const unsubscribeSecondProjectThreadList =
      secondProjectThreadListObserver.subscribe(() => {});
    firstProjectThreadListQueryFn.mockClear();
    secondProjectThreadListQueryFn.mockClear();

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["read-state-changed"],
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(firstProjectThreadListQueryFn).toHaveBeenCalledTimes(1);
    expect(secondProjectThreadListQueryFn).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryState(secondProjectThreadListKey)?.isInvalidated,
    ).not.toBe(true);

    unsubscribeFirstProjectThreadList();
    unsubscribeSecondProjectThreadList();
    effects.dispose();
  });

  it("patches cached thread list pending interaction state from notification metadata", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");
    const threadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const sidebarNavigationKey = sidebarNavigationQueryKey();
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(timelineKey, {
      rows: [],
      timelinePage: {
        topLevelLimit: 100,
        returnedOlderTopLevelRowCount: 0,
        olderCursor: null,
        historySnapshot: "snapshot-1",
        olderRowsSourceSeqEnd: null,
      },
    });
    queryClient.setQueryData<CachedThreadListEntryFixture[]>(threadListKey, [
      { hasPendingInteraction: false, id: "thr_1" },
    ]);
    queryClient.setQueryData<CachedSidebarNavigationFixture>(
      sidebarNavigationKey,
      {
        projects: [
          { threads: [{ hasPendingInteraction: false, id: "thr_1" }] },
        ],
        personalProject: { threads: [] },
      },
    );

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { hasPendingInteraction: true, projectId: "project-1" },
      changes: ["interactions-changed"],
    });
    vi.advanceTimersByTime(50);

    expect(
      queryClient
        .getQueryData<CachedThreadListEntryFixture[]>(threadListKey)
        ?.at(0)?.hasPendingInteraction,
    ).toBe(true);
    expect(
      queryClient
        .getQueryData<CachedSidebarNavigationFixture>(sidebarNavigationKey)
        ?.projects.at(0)
        ?.threads.at(0)?.hasPendingInteraction,
    ).toBe(true);
    expect(queryClient.getQueryState(threadKey)?.isInvalidated).not.toBe(true);
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).not.toBe(
      true,
    );

    effects.dispose();
  });

  it("patches cached thread list status from notification metadata instead of refetching the sidebar bootstrap", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const sidebarNavigationKey = sidebarNavigationQueryKey();
    const idleRow = {
      activity: NO_THREAD_ACTIVITY,
      archivedAt: null,
      id: "thr_1",
      latestAttentionAt: 100,
      runtime: { displayStatus: "idle" },
      status: "idle",
      updatedAt: 100,
    };
    const otherRow = {
      activity: NO_THREAD_ACTIVITY,
      id: "thr_2",
      latestAttentionAt: 50,
      runtime: { displayStatus: "idle" },
      status: "idle",
      updatedAt: 50,
    };
    const threadListQueryFn = vi.fn(async () => [idleRow, otherRow]);
    const sidebarQueryFn = vi.fn(async () => ({
      projects: [{ threads: [idleRow, otherRow] }],
      personalProject: { threads: [] },
    }));
    const observers = [
      new QueryObserver(queryClient, {
        queryKey: threadListKey,
        queryFn: threadListQueryFn,
        staleTime: Infinity,
      }),
      new QueryObserver(queryClient, {
        queryKey: sidebarNavigationKey,
        queryFn: sidebarQueryFn,
        staleTime: Infinity,
      }),
    ];
    const unsubscribers = observers.map((observer) =>
      observer.subscribe(() => {}),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
    expect(threadListQueryFn).toHaveBeenCalledTimes(1);

    const statusChange = {
      statusChangedAt: 200,
      activity: { ...NO_THREAD_ACTIVITY, activePlanModeCount: 1 },
      latestAttentionAt: 100,
      runtime: {
        displayStatus: "active",
        failure: null,
      },
      status: "active",
      updatedAt: 200,
    } as const;
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1", statusChange },
      changes: ["status-changed"],
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
    expect(threadListQueryFn).toHaveBeenCalledTimes(1);
    expect(
      queryClient.getQueryState(sidebarNavigationKey)?.isInvalidated,
    ).not.toBe(true);
    const sidebarThreads = queryClient.getQueryData<{
      projects: { threads: (typeof idleRow)[] }[];
    }>(sidebarNavigationKey)?.projects[0]?.threads;
    expect(sidebarThreads?.[0]).toEqual({ ...idleRow, ...statusChange });
    expect(sidebarThreads?.[1]).toBe(otherRow);
    expect(
      queryClient.getQueryData<(typeof idleRow)[]>(threadListKey)?.[0],
    ).toEqual({ ...idleRow, ...statusChange });

    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
    effects.dispose();
  });

  it("refetches a project list and its forks list once each for a bare status change", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const projectListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const forksListKey = threadListQueryKey({
      archived: false,
      originKind: "fork",
      projectId: "project-1",
      sourceThreadId: "thr_1",
    });
    const createListQueryFn = () =>
      vi.fn(
        () =>
          new Promise<unknown[]>((resolve) => {
            setTimeout(() => resolve([]), 20);
          }),
      );
    const projectQueryFn = createListQueryFn();
    const forksQueryFn = createListQueryFn();
    const projectObserver = new QueryObserver(queryClient, {
      queryKey: projectListKey,
      queryFn: projectQueryFn,
      staleTime: Infinity,
    });
    const forksObserver = new QueryObserver(queryClient, {
      queryKey: forksListKey,
      queryFn: forksQueryFn,
      staleTime: Infinity,
    });
    const unsubscribeProject = projectObserver.subscribe(() => {});
    const unsubscribeForks = forksObserver.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(20);
    expect(projectQueryFn).toHaveBeenCalledTimes(1);
    expect(forksQueryFn).toHaveBeenCalledTimes(1);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_2",
      metadata: { projectId: "project-1" },
      changes: ["status-changed"],
    });
    await vi.advanceTimersByTimeAsync(1_500);

    expect(projectQueryFn).toHaveBeenCalledTimes(2);
    expect(forksQueryFn).toHaveBeenCalledTimes(2);

    unsubscribeProject();
    unsubscribeForks();
    effects.dispose();
  });

  it("refetches over a patched row when a bare status-changed arrives while visible", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const sidebarNavigationKey = sidebarNavigationQueryKey();
    const idleRow = {
      activity: NO_THREAD_ACTIVITY,
      id: "thr_1",
      latestAttentionAt: 100,
      statusChangedAt: 100,
      runtime: { displayStatus: "idle" },
      status: "idle",
      updatedAt: 100,
    };
    const stoppedRow = { ...idleRow, statusChangedAt: 300, updatedAt: 300 };
    let serverRow = idleRow;
    const sidebarQueryFn = vi.fn(async () => ({
      projects: [{ threads: [serverRow] }],
      personalProject: { threads: [] },
    }));
    const observer = new QueryObserver(queryClient, {
      queryKey: sidebarNavigationKey,
      queryFn: sidebarQueryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: {
        projectId: "project-1",
        statusChange: {
          statusChangedAt: 200,
          activity: NO_THREAD_ACTIVITY,
          latestAttentionAt: 100,
          runtime: {
            displayStatus: "active",
            failure: null,
          },
          status: "active",
          updatedAt: 200,
        },
      },
      changes: ["status-changed"],
    });

    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
    expect(
      queryClient.getQueryData<{
        projects: { threads: (typeof idleRow)[] }[];
      }>(sidebarNavigationKey)?.projects[0]?.threads[0]?.status,
    ).toBe("active");

    serverRow = stoppedRow;
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["status-changed"],
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    expect(
      queryClient.getQueryData<{
        projects: { threads: (typeof idleRow)[] }[];
      }>(sidebarNavigationKey)?.projects[0]?.threads[0],
    ).toEqual(stoppedRow);

    unsubscribe();
    effects.dispose();
  });

  it("lets a sidebar fetch already in flight finish without its stale snapshot overwriting the patched status", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const sidebarNavigationKey = sidebarNavigationQueryKey();
    const idleRow = {
      activity: NO_THREAD_ACTIVITY,
      id: "thr_1",
      latestAttentionAt: 100,
      runtime: { displayStatus: "idle" },
      status: "idle",
      updatedAt: 100,
    };
    const activeRow = {
      ...idleRow,
      runtime: { displayStatus: "active" },
      status: "active",
      updatedAt: 200,
    };
    let activated = false;
    const responses: { activated: boolean; resolve: () => void }[] = [];
    const signals: AbortSignal[] = [];
    const sidebarQueryFn = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<{
          projects: { threads: (typeof idleRow)[] }[];
          personalProject: { threads: never[] };
        }>((resolve) => {
          signals.push(signal);
          const snapshot = activated ? activeRow : idleRow;
          responses.push({
            activated,
            resolve: () =>
              resolve({
                projects: [{ threads: [snapshot] }],
                personalProject: { threads: [] },
              }),
          });
        }),
    );
    const observer = new QueryObserver(queryClient, {
      queryKey: sidebarNavigationKey,
      queryFn: sidebarQueryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    responses.shift()?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["title-changed"],
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    const staleResponse = responses.shift();

    activated = true;
    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: {
        projectId: "project-1",
        statusChange: {
          statusChangedAt: 200,
          activity: NO_THREAD_ACTIVITY,
          latestAttentionAt: 100,
          runtime: {
            displayStatus: "active",
            failure: null,
          },
          status: "active",
          updatedAt: 200,
        },
      },
      changes: ["status-changed"],
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);
    staleResponse?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      queryClient.getQueryData<{
        projects: { threads: (typeof idleRow)[] }[];
      }>(sidebarNavigationKey)?.projects[0]?.threads[0]?.status,
    ).toBe("active");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(3);
    responses.shift()?.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(
      queryClient.getQueryData<{
        projects: { threads: (typeof idleRow)[] }[];
      }>(sidebarNavigationKey)?.projects[0]?.threads[0]?.status,
    ).toBe("active");

    unsubscribe();
    effects.dispose();
  });

  it("completes a slow sidebar read through a steady stream of status changes", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const sidebarNavigationKey = sidebarNavigationQueryKey();
    const signals: AbortSignal[] = [];
    const pending: (() => void)[] = [];
    const sidebarQueryFn = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<{
          projects: never[];
          personalProject: { threads: never[] };
        }>((resolve) => {
          signals.push(signal);
          pending.push(() =>
            resolve({ projects: [], personalProject: { threads: [] } }),
          );
        }),
    );
    queryClient.setQueryData(sidebarNavigationKey, {
      projects: [],
      personalProject: { threads: [] },
    });
    const observer = new QueryObserver(queryClient, {
      queryKey: sidebarNavigationKey,
      queryFn: sidebarQueryFn,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    void queryClient.invalidateQueries({ queryKey: sidebarNavigationKey });
    await vi.advanceTimersByTimeAsync(0);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);

    for (let index = 0; index < 10; index += 1) {
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: `thr_${index}`,
        metadata: {
          projectId: "project-1",
          statusChange: {
            statusChangedAt: 200,
            activity: NO_THREAD_ACTIVITY,
            latestAttentionAt: 100,
            runtime: { displayStatus: "active", failure: null },
            status: "active",
            updatedAt: 200 + index,
          },
        },
        changes: ["status-changed"],
      });
      await vi.advanceTimersByTimeAsync(300);
    }

    expect(sidebarQueryFn).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);
    pending.shift()?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    pending.shift()?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sidebarQueryFn).toHaveBeenCalledTimes(2);
    expect(observer.getCurrentResult().fetchStatus).toBe("idle");

    unsubscribe();
    effects.dispose();
  });

  it("invalidates thread list and detail but not timeline for parent changes", () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const threadKey = threadQueryKey("thr_1");
    const timelineKey = threadTimelineQueryKey("thr_1");
    const firstProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const secondProjectThreadListKey = threadListQueryKey({
      archived: false,
      projectId: "project-2",
    });
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(firstProjectThreadListKey, []);
    queryClient.setQueryData(secondProjectThreadListKey, []);
    queryClient.setQueryData(timelineKey, {
      rows: [],
      timelinePage: {
        topLevelLimit: 100,
        returnedOlderTopLevelRowCount: 0,
        olderCursor: null,
        historySnapshot: "snapshot-1",
        olderRowsSourceSeqEnd: null,
      },
    });

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      metadata: { projectId: "project-1" },
      changes: ["parent-changed"],
    });
    vi.advanceTimersByTime(50);

    expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);
    expect(
      queryClient.getQueryState(firstProjectThreadListKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(secondProjectThreadListKey)?.isInvalidated,
    ).not.toBe(true);
    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).not.toBe(
      true,
    );

    effects.dispose();
  });

  it("invalidates cached project prompt history only for the changed project on project threads-changed events", () => {
    const {
      effects,
      firstProjectHistoryKey,
      queryClient,
      secondProjectHistoryKey,
    } = createRealtimeEffectsTestContext();

    effects.handleChanged({
      type: "changed",
      entity: "project",
      id: "project-1",
      changes: ["threads-changed"],
    });

    expect(
      queryClient.getQueryState(firstProjectHistoryKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(secondProjectHistoryKey)?.isInvalidated,
    ).not.toBe(true);

    effects.dispose();
  });

  it("falls back to invalidating all cached project prompt histories when a project threads-changed event has no id", () => {
    const {
      effects,
      firstProjectHistoryKey,
      queryClient,
      secondProjectHistoryKey,
    } = createRealtimeEffectsTestContext();

    effects.handleChanged({
      type: "changed",
      entity: "project",
      changes: ["threads-changed"],
    });

    expect(
      queryClient.getQueryState(firstProjectHistoryKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(secondProjectHistoryKey)?.isInvalidated,
    ).toBe(true);

    effects.dispose();
  });

  it("invalidates project source dependent queries for the changed project", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const projectsKey = projectsQueryKey();
    const localPathKey = hostPathExistenceQueryKey("host-1", [
      "/workspace/project",
    ]);
    const firstProjectPathsKey = projectPathsQueryKey(
      "project-1",
      null,
      "host-1",
      "",
      20,
      true,
      true,
      "main",
    );
    const secondProjectPathsKey = projectPathsQueryKey(
      "project-2",
      null,
      "host-2",
      "",
      20,
      true,
      true,
      "main",
    );
    const firstProjectSourceBranchesKey = projectSourceBranchesQueryKey(
      "project-1",
      "host-1",
    );
    const secondProjectSourceBranchesKey = projectSourceBranchesQueryKey(
      "project-2",
      "host-1",
    );
    queryClient.setQueryData(projectsKey, []);
    queryClient.setQueryData(localPathKey, []);
    queryClient.setQueryData(firstProjectPathsKey, []);
    queryClient.setQueryData(secondProjectPathsKey, []);
    queryClient.setQueryData(firstProjectSourceBranchesKey, []);
    queryClient.setQueryData(secondProjectSourceBranchesKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "project",
      id: "project-1",
      changes: ["project-sources-changed"],
    });

    expect(queryClient.getQueryState(projectsKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(localPathKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(firstProjectPathsKey)?.isInvalidated).toBe(
      true,
    );
    expect(
      queryClient.getQueryState(firstProjectSourceBranchesKey)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(secondProjectPathsKey)?.isInvalidated,
    ).not.toBe(true);
    expect(
      queryClient.getQueryState(secondProjectSourceBranchesKey)?.isInvalidated,
    ).not.toBe(true);

    effects.dispose();
  });

  it("marks only the timeline and loaded turn details stale when an unviewed thread's history is compacted", async () => {
    vi.useFakeTimers();
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const timelineKey = threadTimelineQueryKey("thr_1");
    const outlineKey = threadConversationOutlineQueryKey("thr_1", "user");
    const turnDetailsKey = threadTimelineTurnSummaryDetailsQueryKey({
      itemId: null,
      threadId: "thr_1",
      turnId: "turn_1",
      sourceSeqStart: 1,
      sourceSeqEnd: 2,
    });
    const threadKey = threadQueryKey("thr_1");
    const sidebarNavigationKey = sidebarNavigationQueryKey();
    const threadSearchKey = threadSearchQueryKey({
      limitPerGroup: 20,
      query: "needle",
    });
    const promptHistoryKey = threadPromptHistoryQueryKey("thr_1");
    queryClient.setQueryData(timelineKey, { rows: [] });
    queryClient.setQueryData(outlineKey, { items: [] });
    queryClient.setQueryData(turnDetailsKey, { rows: [] });
    queryClient.setQueryData(threadKey, { id: "thr_1" });
    queryClient.setQueryData(sidebarNavigationKey, {
      projects: [],
      personalProject: { threads: [] },
    });
    queryClient.setQueryData(threadSearchKey, {
      active: { results: [], total: 0 },
      archived: { results: [], total: 0 },
    });
    queryClient.setQueryData(promptHistoryKey, []);

    effects.handleChanged({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["history-compacted"],
    });
    await vi.advanceTimersByTimeAsync(50);

    expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(turnDetailsKey)?.isInvalidated).toBe(true);
    for (const queryKey of [
      outlineKey,
      threadKey,
      sidebarNavigationKey,
      threadSearchKey,
      promptHistoryKey,
    ]) {
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false);
    }

    effects.dispose();
  });

  it("applies the reconnect watermark from the connected event", () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    const disconnectedAt = Date.now();
    const staleKey = threadQueryKey("thr_stale");
    const freshKey = threadQueryKey("thr_fresh");
    queryClient.setQueryData(
      staleKey,
      { id: "thr_stale" },
      { updatedAt: disconnectedAt - 1 },
    );
    queryClient.setQueryData(
      freshKey,
      { id: "thr_fresh" },
      { updatedAt: disconnectedAt + 1 },
    );

    effects.handleConnected({ reconnected: true, disconnectedAt });

    expect(queryClient.getQueryState(staleKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(freshKey)?.isInvalidated).toBe(false);
    effects.dispose();
  });

  it("refetches only active timeline, thread, and sidebar queries on resume without cancelling in-flight fetches", async () => {
    const { effects, queryClient } = createRealtimeEffectsTestContext();
    let resolveTimeline: (value: string) => void = () => {};
    const timelineFn = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("timeline-1")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveTimeline = resolve;
          }),
      );
    const threadFn = vi.fn<() => Promise<string>>().mockResolvedValue("t");
    const sidebarFn = vi.fn<() => Promise<string>>().mockResolvedValue("s");
    const projectsFn = vi.fn<() => Promise<string>>().mockResolvedValue("p");
    const observers = [
      { queryKey: threadTimelineQueryKey("thr_1"), queryFn: timelineFn },
      { queryKey: threadQueryKey("thr_1"), queryFn: threadFn },
      { queryKey: sidebarNavigationQueryKey(), queryFn: sidebarFn },
      { queryKey: projectsQueryKey(), queryFn: projectsFn },
    ].map(
      ({ queryKey, queryFn }) =>
        new QueryObserver<string>(queryClient, {
          queryKey,
          queryFn,
          staleTime: Infinity,
          refetchOnWindowFocus: false,
        }),
    );
    const unsubscribes = observers.map((observer) =>
      observer.subscribe(() => {}),
    );
    const inactiveTimelineKey = threadTimelineQueryKey("thr_inactive");
    queryClient.setQueryData(inactiveTimelineKey, "cached");
    try {
      await vi.waitFor(() =>
        expect(
          observers.every((observer) => observer.getCurrentResult().isSuccess),
        ).toBe(true),
      );

      const wakeEpisode = 1;
      effects.handleResumed({ releasedTargets: [], wakeEpisode });
      effects.handleResumed({ releasedTargets: [], wakeEpisode });

      await vi.waitFor(() => expect(sidebarFn).toHaveBeenCalledTimes(2));
      expect(threadFn).toHaveBeenCalledTimes(2);
      expect(timelineFn).toHaveBeenCalledTimes(2);
      expect(projectsFn).toHaveBeenCalledTimes(1);
      expect(queryClient.getQueryState(inactiveTimelineKey)?.fetchStatus).toBe(
        "idle",
      );

      resolveTimeline("timeline-2");
      await vi.waitFor(() =>
        expect(observers[0]?.getCurrentResult().data).toBe("timeline-2"),
      );
    } finally {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
      effects.dispose();
    }
  });

  it("refetches each active realtime query once per wake episode, re-requesting only what the episode's catch-up has not refreshed", async () => {
    vi.useFakeTimers();
    try {
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const respondAfter = <T>(ms: number, value: T) =>
        new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
      const timelineFn = vi
        .fn<() => Promise<string>>()
        .mockImplementationOnce(() => respondAfter(10, "timeline-1"))
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) =>
              setTimeout(() => reject(new Error("network lost")), 10),
            ),
        )
        .mockImplementation(() => respondAfter(10, "timeline-3"));
      const threadFn = vi.fn(() => respondAfter(10, "thread"));
      const sidebarFn = vi.fn(() => respondAfter(10, "sidebar"));
      const unsubscribes = [
        { queryKey: threadTimelineQueryKey("thr_1"), queryFn: timelineFn },
        { queryKey: threadQueryKey("thr_1"), queryFn: threadFn },
        { queryKey: sidebarNavigationQueryKey(), queryFn: sidebarFn },
      ].map(({ queryKey, queryFn }) =>
        new QueryObserver<string>(queryClient, {
          queryKey,
          queryFn,
          staleTime: Infinity,
          refetchOnWindowFocus: false,
        }).subscribe(() => {}),
      );
      const calls = () => [
        timelineFn.mock.calls.length,
        threadFn.mock.calls.length,
        sidebarFn.mock.calls.length,
      ];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(calls()).toEqual([1, 1, 1]);

      const wakeEpisode = 1;
      effects.handleResumed({ releasedTargets: [], wakeEpisode });
      expect(calls()).toEqual([2, 2, 2]);
      await vi.advanceTimersByTimeAsync(5);
      effects.handleResumed({ releasedTargets: [], wakeEpisode });
      expect(calls()).toEqual([2, 2, 2]);

      await vi.advanceTimersByTimeAsync(10);
      expect(
        queryClient.getQueryState(threadTimelineQueryKey("thr_1"))?.status,
      ).toBe("error");
      await vi.advanceTimersByTimeAsync(900);
      effects.handleResumed({ releasedTargets: [], wakeEpisode });
      expect(calls()).toEqual([3, 2, 2]);
      await vi.advanceTimersByTimeAsync(10);
      effects.handleResumed({ releasedTargets: [], wakeEpisode });
      expect(calls()).toEqual([3, 2, 2]);

      effects.handleResumed({
        releasedTargets: [],
        wakeEpisode: 2,
      });
      expect(calls()).toEqual([4, 3, 3]);

      for (const unsubscribe of unsubscribes) unsubscribe();
      effects.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a wake fetch that failed on the episode's next signal, even after a local cache patch advanced the query's data", async () => {
    vi.useFakeTimers();
    try {
      const { effects, queryClient } = createRealtimeEffectsTestContext();
      const timelineKey = threadTimelineQueryKey("thr_1");
      const respondAfter = (ms: number, value: string) =>
        new Promise<string>((resolve) => setTimeout(() => resolve(value), ms));
      const timelineFn = vi
        .fn<() => Promise<string>>()
        .mockImplementationOnce(() => respondAfter(10, "timeline-1"))
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) =>
              setTimeout(() => reject(new Error("network lost")), 10),
            ),
        )
        .mockImplementation(() => respondAfter(10, "timeline-3"));
      const unsubscribe = new QueryObserver<string>(queryClient, {
        queryKey: timelineKey,
        queryFn: timelineFn,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
      }).subscribe(() => {});
      await vi.advanceTimersByTimeAsync(1_000);
      expect(timelineFn).toHaveBeenCalledTimes(1);

      effects.handleResumed({ releasedTargets: [], wakeEpisode: 1 });
      expect(timelineFn).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5);
      queryClient.setQueryData(timelineKey, "patched");
      await vi.advanceTimersByTimeAsync(10);
      expect(queryClient.getQueryState(timelineKey)?.status).toBe("error");

      effects.handleResumed({ releasedTargets: [], wakeEpisode: 1 });
      expect(timelineFn).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(10);
      expect(queryClient.getQueryData(timelineKey)).toBe("timeline-3");

      effects.handleResumed({ releasedTargets: [], wakeEpisode: 1 });
      expect(timelineFn).toHaveBeenCalledTimes(3);

      unsubscribe();
      effects.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips the resume refetch while the document is hidden", () => {
    const visibility = createFakeVisibility();
    const { effects, queryClient } =
      createRealtimeEffectsTestContext(visibility);
    const sidebarFn = vi.fn<() => Promise<string>>().mockResolvedValue("s");
    queryClient.setQueryData(sidebarNavigationQueryKey(), "cached");
    const observer = new QueryObserver<string>(queryClient, {
      queryKey: sidebarNavigationQueryKey(),
      queryFn: sidebarFn,
      staleTime: Infinity,
      refetchOnWindowFocus: false,
    });
    const unsubscribe = observer.subscribe(() => {});
    visibility.setVisible(false);

    effects.handleResumed({
      releasedTargets: [],
      wakeEpisode: 1,
    });

    expect(sidebarFn).not.toHaveBeenCalled();
    unsubscribe();
    effects.dispose();
  });

  describe("while the document is hidden", () => {
    it("merges thread changes and flushes them once on visible", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();
      const { effects, queryClient } =
        createRealtimeEffectsTestContext(visibility);
      const threadKey = threadQueryKey("thr_1");
      const timelineKey = threadTimelineQueryKey("thr_1");
      const sidebarNavigationKey = sidebarNavigationQueryKey();
      queryClient.setQueryData(threadKey, { id: "thr_1" });
      queryClient.setQueryData(timelineKey, { rows: [] });
      queryClient.setQueryData<CachedSidebarNavigationFixture>(
        sidebarNavigationKey,
        { projects: [], personalProject: { threads: [] } },
      );

      visibility.setVisible(false);
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        changes: ["status-changed"],
      });
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        changes: ["events-appended"],
      });
      vi.advanceTimersByTime(1000);

      expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(false);
      expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(false);
      expect(
        queryClient.getQueryState(sidebarNavigationKey)?.isInvalidated,
      ).toBe(false);

      visibility.setVisible(true);

      expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
      expect(
        queryClient.getQueryState(sidebarNavigationKey)?.isInvalidated,
      ).toBe(true);
      effects.dispose();
    });

    it("writes a carried status into the open thread and sidebar row without refetching", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();
      const { effects, queryClient } =
        createRealtimeEffectsTestContext(visibility);
      const threadKey = threadQueryKey("thr_1");
      const sidebarNavigationKey = sidebarNavigationQueryKey();
      const activeThread = {
        id: "thr_1",
        lastReadAt: 100,
        latestAttentionAt: 100,
        runtime: { displayStatus: "active" },
        status: "active",
        title: "Thread",
        updatedAt: 100,
      };
      queryClient.setQueryData(threadKey, activeThread);
      queryClient.setQueryData(sidebarNavigationKey, {
        projects: [
          { threads: [{ ...activeThread, activity: NO_THREAD_ACTIVITY }] },
        ],
        personalProject: { threads: [] },
      });
      const idleChange = {
        statusChangedAt: 300,
        activity: NO_THREAD_ACTIVITY,
        latestAttentionAt: 300,
        runtime: { displayStatus: "idle", failure: null },
        status: "idle",
        updatedAt: 300,
      } as const;

      visibility.setVisible(false);
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        metadata: { projectId: "project-1", statusChange: idleChange },
        changes: ["status-changed"],
      });

      expect(queryClient.getQueryData(threadKey)).toEqual({
        ...activeThread,
        latestAttentionAt: 300,
        runtime: { displayStatus: "idle", failure: null },
        status: "idle",
        updatedAt: 300,
      });
      expect(
        queryClient.getQueryData<{
          projects: { threads: { latestAttentionAt: number }[] }[];
        }>(sidebarNavigationKey)?.projects[0]?.threads[0]?.latestAttentionAt,
      ).toBe(300);
      expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(false);

      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        metadata: {
          projectId: "project-1",
          statusChange: {
            ...idleChange,
            statusChangedAt: 200,
            runtime: { displayStatus: "active", failure: null },
            status: "active",
            updatedAt: 200,
          },
        },
        changes: ["status-changed"],
      });
      expect(queryClient.getQueryData(threadKey)).toMatchObject({
        status: "idle",
        updatedAt: 300,
      });

      visibility.setVisible(true);
      expect(queryClient.getQueryState(threadKey)?.isInvalidated).toBe(true);
      effects.dispose();
    });

    it("refetches when a bare status-changed follows one that carried the row", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();
      const { effects, queryClient } =
        createRealtimeEffectsTestContext(visibility);
      const sidebarNavigationKey = sidebarNavigationQueryKey();
      const idleRow = {
        activity: NO_THREAD_ACTIVITY,
        id: "thr_1",
        latestAttentionAt: 100,
        runtime: { displayStatus: "idle" },
        status: "idle",
        updatedAt: 100,
      };
      queryClient.setQueryData(sidebarNavigationKey, {
        projects: [{ threads: [idleRow] }],
        personalProject: { threads: [] },
      });

      visibility.setVisible(false);
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        metadata: {
          projectId: "project-1",
          statusChange: {
            statusChangedAt: 200,
            activity: NO_THREAD_ACTIVITY,
            latestAttentionAt: 100,
            runtime: {
              displayStatus: "active",
              failure: null,
            },
            status: "active",
            updatedAt: 200,
          },
        },
        changes: ["status-changed"],
      });
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        changes: ["status-changed"],
      });
      visibility.setVisible(true);

      expect(
        queryClient.getQueryData<{
          projects: { threads: (typeof idleRow)[] }[];
        }>(sidebarNavigationKey)?.projects[0]?.threads[0],
      ).toMatchObject({ status: "active", updatedAt: 200 });
      expect(
        queryClient.getQueryState(sidebarNavigationKey)?.isInvalidated,
      ).toBe(true);
      effects.dispose();
    });

    it("still resyncs the sidebar when a hidden flush precedes the reconnect", () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();
      const { effects, queryClient } =
        createRealtimeEffectsTestContext(visibility);
      const sidebarNavigationKey = sidebarNavigationQueryKey();
      queryClient.setQueryData(sidebarNavigationKey, {
        projects: [
          {
            threads: [
              {
                activity: NO_THREAD_ACTIVITY,
                id: "thr_1",
                latestAttentionAt: 100,
                runtime: {
                  displayStatus: "idle",
                },
                status: "idle",
                updatedAt: 100,
              },
            ],
          },
        ],
        personalProject: { threads: [] },
      });
      vi.advanceTimersByTime(1000);
      const disconnectedAt = Date.now();

      visibility.setVisible(false);
      vi.advanceTimersByTime(1000);
      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        metadata: {
          projectId: "project-1",
          statusChange: {
            statusChangedAt: 200,
            activity: NO_THREAD_ACTIVITY,
            latestAttentionAt: 200,
            runtime: {
              displayStatus: "active",
              failure: null,
            },
            status: "active",
            updatedAt: 200,
          },
        },
        changes: ["status-changed"],
      });
      vi.advanceTimersByTime(60_000);
      visibility.setVisible(true);
      effects.handleConnected({ reconnected: true, disconnectedAt });

      expect(
        queryClient.getQueryState(sidebarNavigationKey)?.isInvalidated,
      ).toBe(true);
      effects.dispose();
    });

    it.each([true, false])(
      "refreshes only the sidebar for hidden thread changes when refreshSidebarWhileHidden is %s",
      async (refreshSidebarWhileHidden) => {
        vi.useFakeTimers();
        const visibility = createFakeVisibility();
        const { effects, queryClient } = createRealtimeEffectsTestContext(
          visibility,
          refreshSidebarWhileHidden,
        );
        const sidebarNavigationKey = sidebarNavigationQueryKey();
        const timelineKey = threadTimelineQueryKey("thr_1");
        queryClient.setQueryData(sidebarNavigationKey, {
          projects: [],
          personalProject: { threads: [] },
        });
        queryClient.setQueryData(timelineKey, { rows: [] });
        visibility.setVisible(false);

        effects.handleChanged({
          type: "changed",
          entity: "thread",
          id: "thr_1",
          changes: ["events-appended"],
        });
        await vi.advanceTimersByTimeAsync(5_000);

        expect(
          queryClient.getQueryState(sidebarNavigationKey)?.isInvalidated,
        ).toBe(refreshSidebarWhileHidden);
        expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(
          false,
        );
        effects.dispose();
      },
    );

    it("holds a debounce that elapses hidden and non-thread changes until visible", async () => {
      vi.useFakeTimers();
      const visibility = createFakeVisibility();
      const { effects, queryClient } =
        createRealtimeEffectsTestContext(visibility);
      const timelineKey = threadTimelineQueryKey("thr_1");
      const workStatusKey = environmentFilePreviewQueryKey(
        "env-1",
        "README.md",
        WORKING_TREE,
      );
      const projectsKey = projectsQueryKey();
      const configKey = systemConfigQueryKey();
      queryClient.setQueryData(timelineKey, { rows: [] });
      queryClient.setQueryData(workStatusKey, null);
      queryClient.setQueryData(projectsKey, []);
      queryClient.setQueryData(configKey, makeSystemConfig());

      effects.handleChanged({
        type: "changed",
        entity: "thread",
        id: "thr_1",
        changes: ["events-appended"],
      });
      visibility.setVisible(false);
      vi.advanceTimersByTime(250);
      effects.handleChanged({
        type: "changed",
        entity: "environment",
        id: "env-1",
        changes: ["work-status-changed"],
      });
      effects.handleChanged({
        type: "changed",
        entity: "host",
        changes: ["host-connected"],
      });
      effects.handleChanged({
        type: "changed",
        entity: "system",
        changes: ["config-changed"],
      });
      await vi.advanceTimersByTimeAsync(1000);

      expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(false);
      expect(queryClient.getQueryState(workStatusKey)?.isInvalidated).toBe(
        false,
      );
      expect(queryClient.getQueryState(projectsKey)?.isInvalidated).toBe(false);
      expect(queryClient.getQueryState(configKey)?.isInvalidated).toBe(false);

      visibility.setVisible(true);
      await vi.advanceTimersByTimeAsync(250);

      expect(queryClient.getQueryState(timelineKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(workStatusKey)?.isInvalidated).toBe(
        true,
      );
      expect(queryClient.getQueryState(projectsKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(configKey)?.isInvalidated).toBe(true);
      effects.dispose();
    });
  });
});
