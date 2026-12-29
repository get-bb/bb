import { withPlainNames } from "@get-bb/plugin-sdk/internal/plain-names";
import { useCallback, useMemo } from "react";
import { useStore } from "jotai";
import {
  PERSONAL_PROJECT_ID,
  type Host,
  type ThreadListEntry,
} from "@bb/domain";
import type { PullRequest } from "bb-plugin-bb--github-pr-status/contract";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import type {
  PluginSdkApp,
  PluginSidebarProject,
  PluginSidebarSection,
  PluginSidebarThread,
  PluginSidebarThreadActions,
  PluginSidebarThreadDraftState,
  PluginSidebarThreadRowStatus,
  PluginSidebarThreadShortcut,
  PluginSidebarThreadsState,
} from "@get-bb/plugin-sdk";
import { useSidebarThreadShortcut as useHostSidebarThreadShortcut } from "@/components/sidebar/sidebarThreadShortcuts";
import {
  resolveThreadTitleDisplayText,
  useThreadTitleMentionResources,
  type ThreadTitleMentionResources,
} from "@/components/mentions/ThreadTitleMentions";
import { getThreadDisplayTitle } from "./thread-title";
import {
  usePromptDraftHasInput,
  usePromptDraftInputThreadIds,
} from "@/hooks/usePromptDraftStorage";
import {
  usePluginThreadRowStatus,
  usePluginThreadRowStatuses,
} from "./plugin-thread-row-status";
import { useThreadActions } from "@/components/thread/ThreadActionsProvider";
import { useRetiredSidebarEnvironmentPullRequest } from "./retired-sidebar-pull-request";
import { useHosts } from "@/hooks/queries/host-queries";
import { useArchivedThreads, useThreads } from "@/hooks/queries/thread-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useCompactSidebarPages } from "@/hooks/queries/compact-sidebar-pages";
import {
  usePinThread,
  useUnpinThread,
  useUpdateThread,
} from "@/hooks/mutations/thread-state-mutations";
import { useRouteNavigate } from "@/components/ui/app-route-anchor";
import {
  toPluginSidebarThread,
  type PluginSidebarThreadHostInfo,
} from "./plugin-sidebar-threads";
import { persistentHostIconName } from "./host-display";
import {
  useSidebarThreadEntries,
  useSidebarThreadEntriesStore,
  useSidebarThreadEntry,
} from "./sidebar-thread-entries";
import { openThreadForPlugin } from "./plugin-navigation-hooks";
import { openNewThread } from "./split-layout/openNewThread";
import { getProjectComposeRoutePath } from "./route-paths";
import { useThreadRequests } from "@/lib/thread-requests";
import { getSettingsTargetPath } from "@/lib/settings-sections";
export { lookupCachedThread, resolveThread } from "./cached-thread.js";
const EMPTY_THREADS: readonly PluginSidebarThread[] = [];
const EMPTY_PROJECTS: readonly PluginSidebarProject[] = [];
const EMPTY_SECTIONS: readonly PluginSidebarSection[] = [];
const EMPTY_HOSTS: ReadonlyMap<string, PluginSidebarThreadHostInfo> = new Map();

const hostInfoByHosts = new WeakMap<
  readonly Host[],
  ReadonlyMap<string, PluginSidebarThreadHostInfo>
>();

function hostInfoFor(
  hosts: readonly Host[] | undefined,
): ReadonlyMap<string, PluginSidebarThreadHostInfo> {
  if (hosts === undefined) return EMPTY_HOSTS;
  const cached = hostInfoByHosts.get(hosts);
  if (cached !== undefined) return cached;
  const info = new Map(
    hosts.map(
      (host) =>
        [
          host.id,
          { name: host.name, icon: persistentHostIconName(host) },
        ] as const,
    ),
  );
  hostInfoByHosts.set(hosts, info);
  return info;
}

const pluginSidebarThreadByEntry = new WeakMap<
  ThreadListEntry,
  {
    hostName: string | null;
    hostIcon: string | null;
    displayTitle: string;
    thread: PluginSidebarThread;
  }
>();

function toPluginSidebarThreadCached(
  entry: ThreadListEntry,
  hostsById: ReadonlyMap<string, PluginSidebarThreadHostInfo>,
  titleResources: ThreadTitleMentionResources,
): PluginSidebarThread {
  const host =
    entry.environmentHostId === null
      ? null
      : (hostsById.get(entry.environmentHostId) ?? null);
  const hostName =
    entry.environmentHostId === null
      ? null
      : (host?.name ?? entry.environmentHostId);
  const hostIcon = host?.icon ?? null;
  const displayTitle = resolveThreadTitleDisplayText(
    getThreadDisplayTitle(entry),
    titleResources,
  );
  const cached = pluginSidebarThreadByEntry.get(entry);
  if (
    cached !== undefined &&
    cached.hostName === hostName &&
    cached.hostIcon === hostIcon &&
    cached.displayTitle === displayTitle
  ) {
    return cached.thread;
  }
  const thread = toPluginSidebarThread(entry, hostsById, titleResources);
  pluginSidebarThreadByEntry.set(entry, {
    hostName,
    hostIcon,
    displayTitle,
    thread,
  });
  return thread;
}

export function useSidebarThreads(
  options?: Parameters<PluginSdkApp["experimental_useSidebarThreads"]>[0],
): PluginSidebarThreadsState {
  const lifecycles = options?.experimental_lifecycles;
  const active = !lifecycles?.length || lifecycles.includes("active");
  const includeArchived =
    (options?.experimental_enabled ?? true) &&
    (lifecycles?.includes("archived") ?? false);
  const archived = useArchivedThreads({}, { enabled: includeArchived });
  const fetchArchivedPage = archived.fetchNextPage;
  const fetchNextPage = useCallback(async () => {
    await fetchArchivedPage();
  }, [fetchArchivedPage]);
  const archiveState = useMemo<
    PluginSidebarThreadsState["experimental_archived"]
  >(
    () =>
      includeArchived
        ? {
            status:
              archived.data !== undefined
                ? "ready"
                : archived.isLoadingError
                  ? "error"
                  : "loading",
            hasNextPage: archived.hasNextPage,
            isFetchingNextPage: archived.isFetchingNextPage,
            isFetchNextPageError: archived.isFetchNextPageError,
            fetchNextPage,
          }
        : null,
    [
      includeArchived,
      archived.data,
      archived.isLoadingError,
      archived.hasNextPage,
      archived.isFetchingNextPage,
      archived.isFetchNextPageError,
      fetchNextPage,
    ],
  );
  const filter = options?.experimental_projectFilter;
  const scoped = filter !== undefined;
  const { data: projectThreads, isError: projectError } = useThreads(
    { ...filter, archived: false },
    { enabled: scoped && options?.experimental_enabled !== false },
  );
  const paginate = !scoped && options?.experimental_paginateActive === true;
  const limit = paginate ? options?.limit : undefined;
  const query = useSidebarNavigation({
    view: paginate ? "compact" : !scoped ? "full" : undefined,
    limit,
    enabled: !scoped && options?.experimental_enabled !== false,
  });
  const bootstrap =
    options?.experimental_enabled === false ? undefined : query.data;
  const { data, ...page } = useCompactSidebarPages(
    paginate ? bootstrap : undefined,
    limit,
  );
  const navigation = paginate ? data : bootstrap;
  const {
    fetchNextPage: fetchNextActivePage,
    hasNextPage: hasNextActivePage,
    isFetchingNextPage: isFetchingNextActivePage,
    isFetchNextPageError: isFetchNextActivePageError,
  } = page;
  const { data: hosts } = useHosts();
  const hostsById = hostInfoFor(hosts);
  const titleResources = useThreadTitleMentionResources();

  return useMemo<PluginSidebarThreadsState>(() => {
    if (scoped) {
      return withPlainNames({
        experimental_archived: null,
        status:
          projectThreads !== undefined
            ? "ready"
            : projectError
              ? "error"
              : "loading",
        threads:
          projectThreads?.map((thread) =>
            toPluginSidebarThreadCached(thread, hostsById, titleResources),
          ) ?? EMPTY_THREADS,
        experimental_hosts: hosts ?? [],
        projects: EMPTY_PROJECTS,
        sections: EMPTY_SECTIONS,
      });
    }
    if (navigation === undefined) {
      return withPlainNames({
        experimental_archived: archiveState,
        status: query.isError ? "error" : "loading",
        threads: EMPTY_THREADS,
        experimental_hosts: hosts ?? [],
        projects: EMPTY_PROJECTS,
        sections: EMPTY_SECTIONS,
      });
    }
    const allProjects = [...navigation.projects, navigation.personalProject];
    const selected = new Map<string, ThreadListEntry>();
    if (includeArchived) {
      for (const thread of archived.data?.pages.flat() ?? []) {
        if (thread.archivedAt !== null) selected.set(thread.id, thread);
      }
    }
    if (active) {
      for (const project of allProjects) {
        for (const thread of project.threads) {
          if (thread.archivedAt === null) selected.set(thread.id, thread);
        }
      }
    }
    return withPlainNames({
      experimental_archived: archiveState,
      status: !active && archiveState !== null ? archiveState.status : "ready",
      threads: [...selected.values()].map((thread) =>
        toPluginSidebarThreadCached(thread, hostsById, titleResources),
      ),
      experimental_hosts: hosts ?? [],
      projects: allProjects.map((project) => ({
        id: project.id,
        name: project.name,
        isPersonal: project.id === PERSONAL_PROJECT_ID,
        href: getProjectComposeRoutePath(project.id),
        settingsHref: getSettingsTargetPath({ projectId: project.id }),
      })),
      sections: navigation.sections,
      ...(paginate && navigation.page !== undefined
        ? {
            experimental_page: {
              fetchNextPage: fetchNextActivePage,
              hasNextPage: hasNextActivePage,
              isFetchingNextPage: isFetchingNextActivePage,
              isFetchNextPageError: isFetchNextActivePageError,
            },
          }
        : {}),
    });
  }, [
    navigation,
    paginate,
    scoped,
    projectThreads,
    projectError,
    fetchNextActivePage,
    hasNextActivePage,
    isFetchingNextActivePage,
    isFetchNextActivePageError,
    hostsById,
    hosts,
    query.isError,
    titleResources,
    active,
    includeArchived,
    archived.data,
    archiveState,
  ]);
}

export function useSidebarThreadActions(): PluginSidebarThreadActions {
  const navigate = useRouteNavigate();
  const store = useStore();
  const isCompact = useIsCompactViewport();
  const hostActions = useThreadActions();
  const threadRequests = useThreadRequests();
  const entries = useSidebarThreadEntriesStore();
  const { mutateAsync: pinThreadAsync } = usePinThread();
  const { mutateAsync: unpinThreadAsync } = useUnpinThread();
  const { mutateAsync: updateThreadAsync } = useUpdateThread();

  const requireEntry = useCallback(
    (threadId: string): ThreadListEntry => {
      const entry = entries.get(threadId);
      if (entry === null) {
        throw new Error(`Unknown thread: ${threadId}`);
      }
      return entry;
    },
    [entries],
  );

  return useMemo<PluginSidebarThreadActions>(
    () => ({
      open(threadId, options) {
        const entry = entries.get(threadId);
        if (entry === null) return;
        openThreadForPlugin({
          store,
          navigate,
          projectId: entry.projectId,
          threadId,
          isCompact,
          split: options?.split ?? false,
        });
      },
      openNewThread(options) {
        openNewThread({
          navigate,
          store,
          isCompact,
          ...(options?.projectId !== undefined
            ? { projectId: options.projectId }
            : {}),
          placement: options?.experimental_placement ?? {
            sectionId: options?.sectionId ?? null,
            pinned: false,
          },
          ...(options?.focusPrompt === true ? { focusPrompt: true } : {}),
          ...(options?.environmentId !== undefined
            ? { environmentId: options.environmentId }
            : {}),
          ...(options?.hostId !== undefined ? { hostId: options.hostId } : {}),
        });
      },
      async setPinned(threadId, pinned) {
        const entry = requireEntry(threadId);
        if ((entry.pinnedAt !== null) === pinned) return;
        if (pinned) {
          await pinThreadAsync({ id: threadId });
        } else {
          await unpinThreadAsync({ id: threadId });
        }
      },
      async setRead(threadId, read) {
        const entry = requireEntry(threadId);
        const isRead = (entry.lastReadAt ?? 0) >= entry.latestAttentionAt;
        if (isRead === read) return;
        hostActions.toggleRead(entry);
      },
      async rename(threadId, title) {
        await updateThreadAsync({ id: threadId, title });
      },
      archive(threadId) {
        void threadRequests.requestArchive([threadId]);
      },
      experimental_archiveEnvironmentThreads(environmentId) {
        return hostActions.archiveEnvironmentThreads(environmentId);
      },
      requestDelete(threadId) {
        void threadRequests.requestDelete([threadId]);
      },
    }),
    [
      entries,
      hostActions,
      isCompact,
      navigate,
      pinThreadAsync,
      requireEntry,
      store,
      threadRequests,
      unpinThreadAsync,
      updateThreadAsync,
    ],
  );
}

const NO_DRAFT: PluginSidebarThreadDraftState = Object.freeze({
  hasUnsubmittedDraft: false,
});
const HAS_DRAFT: PluginSidebarThreadDraftState = Object.freeze({
  hasUnsubmittedDraft: true,
});
const EMPTY_DRAFT_IDS: ReadonlySet<string> = new Set();

export function useSidebarThreadDraft(
  threadId: string,
): PluginSidebarThreadDraftState {
  const entry = useSidebarThreadEntry(threadId);
  const hasDraft = usePromptDraftHasInput({
    kind: "thread",
    projectId: entry?.projectId ?? "",
    threadId,
  });
  return entry !== null && hasDraft ? HAS_DRAFT : NO_DRAFT;
}

export function useSidebarThreadDraftIds(
  threads?: readonly Pick<ThreadListEntry, "id" | "projectId">[],
): ReadonlySet<string> {
  const entries = useSidebarThreadEntries(threads === undefined);
  const refs = useMemo(
    () => threads ?? [...entries.values()],
    [threads, entries],
  );
  const ids = usePromptDraftInputThreadIds(refs);
  return ids.size === 0 ? EMPTY_DRAFT_IDS : ids;
}

export function useSidebarThreadRowStatus(
  threadId: string,
): PluginSidebarThreadRowStatus | null {
  return usePluginThreadRowStatus(threadId);
}

export function useSidebarThreadRowStatuses(): ReadonlyMap<
  string,
  PluginSidebarThreadRowStatus
> {
  return usePluginThreadRowStatuses();
}

export function useSidebarThreadShortcut(
  threadId: string,
): PluginSidebarThreadShortcut | null {
  return useHostSidebarThreadShortcut(threadId) ?? null;
}

interface RetiredSidebarThreadPullRequestState {
  isLoading: boolean;
  pullRequest: {
    number: number;
    title: string;
    url: string;
    state: PullRequest["state"];
    attention: PullRequest["attention"];
    experimental_autoMerge: boolean;
    experimental_inMergeQueue: boolean | null;
    experimental_checks: { state: PullRequest["checks"]["state"] };
    experimental_review: { state: PullRequest["review"]["state"] };
    experimental_mergeability: {
      state: PullRequest["mergeability"]["state"];
    };
  } | null;
}

export function useSidebarThreadPullRequest(
  threadId: string,
): RetiredSidebarThreadPullRequestState {
  const entry = useSidebarThreadEntry(threadId);
  const environmentId = entry?.environmentId ?? null;
  const { isLoading, pullRequest } =
    useRetiredSidebarEnvironmentPullRequest(environmentId);

  return useMemo<RetiredSidebarThreadPullRequestState>(
    () => ({
      isLoading,
      pullRequest:
        pullRequest === null
          ? null
          : {
              number: pullRequest.number,
              title: pullRequest.title,
              url: pullRequest.url,
              state: pullRequest.state,
              attention: pullRequest.attention,
              experimental_autoMerge: pullRequest.autoMerge,
              experimental_inMergeQueue: pullRequest.inMergeQueue,
              experimental_checks: { state: pullRequest.checks.state },
              experimental_review: { state: pullRequest.review.state },
              experimental_mergeability: {
                state: pullRequest.mergeability.state,
              },
            },
    }),
    [isLoading, pullRequest],
  );
}
