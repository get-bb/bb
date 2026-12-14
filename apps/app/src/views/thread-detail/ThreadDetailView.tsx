import { AppPanelTabsPublisher } from "@/lib/app-panel-tabs";
import {
  useAppPanelController,
  useSetFixedTabTarget,
} from "@/lib/app-fixed-tab-navigation";
import {
  createPanelActionDestination,
  PluginPanelTabContent,
  usePluginPanelActions,
} from "@/components/plugin/PluginPanelActions";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import { useEnvironmentCheckoutDisplay } from "@/hooks/queries/git-plugin-queries";
import {
  useThreadFixedTabs,
  createThreadFixedTabDescriptor,
  getThreadFixedTabTargetKey,
  type ThreadFixedTabEntry,
} from "@/components/plugin/PluginThreadFixedTabs";
import { queueSplitDownload } from "@/lib/split-prefetch";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useSystemProviderInfo } from "@/hooks/queries/system-provider-info-query";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import { useAtom } from "jotai";
import { useDesktopBrowserReveal } from "@/lib/use-desktop-browser-reveal";
import {
  type ThreadTimelineLinkHandler,
  type ThreadTimelineLocalFileLink,
} from "@/components/thread/timeline";
import { ThreadProviderContext } from "@/components/thread/thread-provider-context";
import { isAbsoluteHostPath } from "@bb/domain";
import type {
  TerminalCreateTarget,
  TerminalSession,
} from "@bb/server-contract";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  PluginDetailTabContent,
  usePluginDetailTabOpener,
} from "@/components/plugin/plugin-detail-navigation";
import { useEnvironment } from "../../hooks/queries/environment-queries";
import { isTransientReadError } from "@/hooks/queries/query-helpers";
import { PageShell } from "@/components/ui/page-shell.js";
import { RouteLoadingSkeleton } from "@/components/ui/route-loading-skeleton";
import { ThreadTimelineLoadingSkeleton } from "@/components/thread/timeline/ThreadTimelineLoadingSkeleton";
import { HEADER_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import type {
  JsonValue,
  PluginThreadActionsInlineItem,
} from "@get-bb/plugin-sdk";
import { ThreadActionsMenu } from "@/components/thread/ThreadActionsMenu";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { cn } from "@bb/shared-ui/lib/utils";
import { PluginThreadHeaderActions } from "@/components/plugin/PluginThreadHeaderActions";
import { ThreadWorkspaceOpenButton } from "@/components/thread/ThreadWorkspaceOpenButton";
import {
  formatEnvironmentDisplay,
  type EnvironmentDisplayHostContext,
} from "@bb/core-ui";
import { useCreateThreadInEnvironment } from "@/hooks/useCreateThreadInEnvironment";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useLiveFileOpenTargets } from "@/hooks/useLiveFileOpenTargets";
import type { LiveFileRoot } from "@/hooks/useResolvedLiveFileTarget";
import { selectHosts, useHosts } from "@/hooks/queries/host-queries";
import { useConnectionAwareQueryState } from "@/hooks/queries/connection-aware-query-state";
import { useThreadTerminals } from "@/hooks/queries/thread-terminal-queries";
import { useThreadTimelineSubscription } from "@/hooks/queries/thread-detail-queries";
import { usePanelBrowser } from "@/components/secondary-panel/usePanelBrowser";
import { usePanelFiles } from "@/components/secondary-panel/usePanelFiles";
import { usePanelTerminals } from "@/components/secondary-panel/usePanelTerminals";
import { WorktreePicker } from "@/components/secondary-panel/WorktreePicker";
import {
  resolveTerminalHost,
  TerminalHostSelector,
} from "@/components/secondary-panel/TerminalHostSelector";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  resolvePickedWorktree,
  resolveWorktreeFileLink,
  useThreadWorktrees,
} from "@/lib/thread-worktrees";
import {
  findEnvironmentDisplayProvider,
  getEnvironmentSummaryChrome,
  isHostAmbiguous,
} from "@/lib/environment-workspace-display";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { resolveAbsoluteFilePath } from "@bb/shared-ui/lib/absolute-file-path";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import {
  getProjectComposeRoutePath,
  type ThreadRoutePathArgs,
} from "@/lib/route-paths";
import { THREAD_INFO_FIXED_TAB_REFERENCE } from "@/components/secondary-panel/thread-info-fixed-tab-navigation";
import { ThreadDetailHeader } from "./ThreadDetailHeader";
import { PluginThreadHeaderRows } from "@/components/plugin/PluginThreadHeaderRows";
import { CORE_THREAD_CONTEXT_ITEMS } from "@/lib/core-thread-context";
import {
  ThreadContextCardHeaderButton,
  ThreadContextCardProvider,
} from "@/components/plugin/PluginThreadContextCard";
import { ThreadScreen, useThreadComposerAddToChat } from "./ThreadScreen";
import { ThreadDetailSecondaryContent } from "./ThreadDetailSecondaryContent";
import {
  useThreadSecondaryPanelDrawerVisibility,
  useThreadSecondaryPanelVisibility,
} from "./useThreadSecondaryPanelVisibility";
import {
  shouldLoadThreadStorageFileList,
  useThreadStorageViewer,
} from "@/components/secondary-panel/useThreadStorageViewer";
import { getThreadConversationCollapsedAtom } from "@/components/secondary-panel/threadSecondaryPanelAtoms";
import { BrowserTabLifecycleObserver } from "@/components/secondary-panel/BrowserTabLifecycleObserver";
import {
  LazyBrowserTabDeck,
  LazyHostFilePreviewTabContent,
  LazyHostScopedFilePreviewTabContent,
  LazyNewTabPage,
  LazyThreadStorageFilePreviewTabContent,
  LazyAttachmentFilePreviewTabContent,
  LazyThreadTerminalPanel,
  LazyWorkspaceFilePreviewTabContent,
} from "@/components/secondary-panel/lazySecondaryPanelComponents";
import { usePanelTabPresenter } from "@/components/secondary-panel/usePanelTabPresenter";
import { createFileOpenerOriginalTab } from "@/components/plugin/file-opener-tabs";
import { ThreadTimelineNavigationProvider } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import {
  resolveThreadEnvironmentAccess,
  useThreadTimelineTitleActions,
} from "./thread-screen-hosts";
import {
  AttachmentOpenerContext,
  type OpenAttachmentRequest,
} from "@/components/secondary-panel/AttachmentOpenerContext";
import { SelectionAddToChatContext } from "@/components/thread/SelectionAddToChatContext";
import {
  usePluginSlotKind,
  type PluginMessageActionSlot,
} from "@/lib/plugin-slots";
import { getFileOpenerClaim } from "@/lib/plugin-slot-resolvers";
import { Icon } from "@bb/shared-ui/icon";
import { getBbDesktopInfo, isDesktopBrowserAvailable } from "@/lib/bb-desktop";
import { UrlOpenRoutingProvider } from "@/lib/url-open-routing";
import {
  AppNavigationHostCapture,
  AppNavigationSurfaceProvider,
  useAppNavigationHost,
  useAppNavigationHostRef,
} from "@/lib/app-navigation-host";
import { getFileBasename } from "@/lib/live-file-navigation";
import {
  useThreadFileTabs,
  type FileSearchSelection,
} from "@/components/secondary-panel/useThreadFileTabs";
import {
  getFilePreviewLineRangeStart,
  isSecondaryFileTab,
  type PromptMentionLinkResolver,
} from "@bb/client-core";
import { useThreadOpenFileSignal } from "@/components/secondary-panel/useThreadOpenFileSignal";
import type {
  SecondaryPanelFixedTab,
  SecondaryPanelRenderableTab,
} from "@/components/secondary-panel/ThreadSecondaryPanel";
import { useThreadDetailThread } from "./useThreadDetailThread";
import {
  buildTerminalSyncedSecondaryFileTabs,
  syncTerminalTabsInFixedPanelState,
} from "@/components/secondary-panel/terminalPanelTabs";
import { usePendingTerminalIds } from "@/components/thread/terminal/pending-terminals";
import {
  buildOpenFileExternallyHandler,
  resolveThreadWorkspaceOpenPath,
} from "./threadWorkspaceOpenPath";
import { useThreadFileLinkOpener } from "@/hooks/useLocalFileLinkOpener";
import {
  resolveThreadLocalFilePath,
  toFileOpenLocation,
} from "@/lib/thread-local-file-links";
import {
  MarkdownLocalFileContextMenuContext,
  MarkdownLocalFileOpenTargetsContext,
  type MarkdownLocalFileContextMenuItem,
} from "@/components/ui/markdown-link-routing";
import {
  useFixedPanelTabsStorageMaintenance,
  useReconciledFixedPanelTabsState,
  useTouchFixedPanelTabsState,
  useUpdateFixedPanelTabsState,
} from "@/lib/fixed-panel-tabs";
import type { SecondaryFileFixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { usePointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import {
  getActiveFixedSecondaryTab,
  useSetThreadSecondaryPanelSelection,
  useToggleThreadSecondaryPanelSelection,
} from "./threadSecondaryPanelSelection";
import { useRouteState } from "@/hooks/useRouteState";
import { usePaneContext } from "./PaneContext";
import { PaneThreadActionCommandHandler } from "./PaneThreadActionCommandHandler";

const EMPTY_TERMINAL_SESSIONS: readonly TerminalSession[] = [];
const THREAD_HEADER_ACTIONS_GROUP = "0_header";
const THREAD_DETAIL_SCREEN_PRESENTATION = { kind: "page" } as const;
const NO_INSTANCE_MESSAGE_ACTIONS: readonly PluginMessageActionSlot[] = [];

type OpenFilePreviewHandler = (relativePath: string) => void;

interface ThreadDetailViewPageProps {
  surface: "page";
}

interface ThreadDetailViewPaneProps extends ThreadRoutePathArgs {
  surface: "pane";
  timelineEnabled: boolean;
}

type ThreadDetailViewProps =
  | ThreadDetailViewPageProps
  | ThreadDetailViewPaneProps;

function buildOpenTargetMenuItemLabel(target: WorkspaceOpenTarget): string {
  return `Open in ${target.label}`;
}

function ThreadDetailNotFound() {
  return (
    <PageShell contentClassName="min-h-full items-center justify-center">
      <p className="py-12 text-center text-sm text-destructive">Not found</p>
    </PageShell>
  );
}

function RoutedThreadDetailView() {
  const { projectId, threadId } = useRouteState();

  if (!projectId || !threadId) {
    return <ThreadDetailNotFound />;
  }

  return (
    <ThreadDetailViewInternal
      projectId={projectId}
      threadId={threadId}
      timelineEnabled
    />
  );
}

queueSplitDownload("queued-messages-list");

const THREAD_TAB_CONTEXT = { kind: "thread" } as const;

export function ThreadDetailView(props: ThreadDetailViewProps) {
  if (props.surface === "pane") {
    return <ThreadDetailViewInternal {...props} />;
  }
  return <RoutedThreadDetailView />;
}

function ThreadDetailViewInternal(
  props: ThreadRoutePathArgs & { timelineEnabled: boolean },
) {
  const { projectId, threadId, timelineEnabled } = props;
  const {
    isFocused,
    isMaximized: isPaneMaximized,
    navigateInPane,
    onRequestClose,
    isBoundedPane,
  } = usePaneContext();
  const navigate = useImmediateRouteNavigate();
  useFixedPanelTabsStorageMaintenance();
  const isCompactViewport = useIsCompactViewport();
  const isPointerCoarse = usePointerCoarse();
  const threadContextCardEnabled = !(isCompactViewport && isPointerCoarse);
  const {
    hasThreadDetailBootstrapSettled,
    threadDetailBootstrapQuery,
    threadQuery: { data: thread, isFetching, isLoadingError, error },
    unreadDividerState,
  } = useThreadDetailThread(threadId, timelineEnabled);
  const environmentQuery = useEnvironment(thread?.environmentId, {
    enabled: hasThreadDetailBootstrapSettled,
    staleTime: 5_000,
  });
  const environment = environmentQuery.data;
  const worktrees = useThreadWorktrees(thread, {
    enabled: hasThreadDetailBootstrapSettled,
  });
  const [pickedWorktreeId, setPickedWorktreeId] = useState<string | null>(null);
  const pickedWorktree = resolvePickedWorktree(worktrees, pickedWorktreeId);
  const runEnvironmentId = thread?.environmentId ?? null;
  const followedWorktree =
    pickedWorktree !== null && pickedWorktree.id !== runEnvironmentId
      ? pickedWorktree
      : null;
  const workspaceTags = useMemo<ReadonlyMap<string, string>>(
    () =>
      new Map(
        worktrees.length > 1
          ? worktrees.map((worktree) => [worktree.id, worktree.tag])
          : [],
      ),
    [worktrees],
  );
  const {
    executionUnavailable,
    gitDiffTabStatus,
    contextEnvironmentId: threadEnvironmentId,
    reusesEnvironment,
  } = resolveThreadEnvironmentAccess({
    thread: thread ?? null,
    environment: environment ?? null,
    environmentLoadFailed: environmentQuery.isError,
  });
  const threadTabEnvironmentId = thread?.environmentId ?? null;
  const threadTabEnvironment = useMemo(
    () =>
      threadTabEnvironmentId === null ? null : { id: threadTabEnvironmentId },
    [threadTabEnvironmentId],
  );
  const threadFixedTabs = useThreadFixedTabs({
    threadId: thread?.id ?? null,
    environmentId: threadTabEnvironmentId,
  });
  const threadFixedViewTabs = useMemo(
    () => threadFixedTabs.entries.map((entry) => entry.tab),
    [threadFixedTabs.entries],
  );
  const fixedPanelTabsState = useReconciledFixedPanelTabsState({
    fixedTabs: threadFixedViewTabs,
    isAuthoritative:
      threadFixedTabs.isReady &&
      (gitDiffTabStatus === "eligible" || gitDiffTabStatus === "ineligible"),
    panelStateId: threadId,
    syncThreadId: threadId,
  });
  const isPersistedSecondaryPanelOpen = fixedPanelTabsState.secondary.isOpen;
  const activeFixedSecondaryTab = getActiveFixedSecondaryTab({
    fixedPanelTabsState,
  });
  const activeFixedSecondaryTabId = activeFixedSecondaryTab?.id ?? null;
  const renderSecondaryPanelAsDrawer = isCompactViewport;
  const secondaryPanelDrawerVisibility =
    useThreadSecondaryPanelDrawerVisibility({
      isCompactViewport: renderSecondaryPanelAsDrawer,
      threadId,
    });
  const isWorkspacePanelOpen = renderSecondaryPanelAsDrawer
    ? secondaryPanelDrawerVisibility.isDrawerVisible
    : isPersistedSecondaryPanelOpen;
  const isSecondaryPanelOpen = isWorkspacePanelOpen;
  const touchFixedPanelTabsState = useTouchFixedPanelTabsState(
    threadId,
    threadId,
  );
  const updateFixedPanelTabsState = useUpdateFixedPanelTabsState(
    threadId,
    threadId,
  );
  const setThreadSecondaryPanel = useSetThreadSecondaryPanelSelection(
    threadId,
    threadId,
  );
  const closeThreadSecondaryPanel = useCallback(() => {
    setThreadSecondaryPanel(null);
  }, [setThreadSecondaryPanel]);
  const toggleDefaultPersistedSecondaryPanel =
    useToggleThreadSecondaryPanelSelection(threadId, threadId);
  const threadQueryState = useConnectionAwareQueryState({
    hasResolvedData: thread !== undefined,
    isFetching: threadDetailBootstrapQuery.isFetching || isFetching,
    isLoadingError,
    isRecoverableLoadingError: isTransientReadError(error),
  });
  const [shouldAutoFocusNewTab, setShouldAutoFocusNewTab] = useState(false);
  const handleNewTabAutoFocusHandled = useCallback(
    () => setShouldAutoFocusNewTab(false),
    [],
  );
  const shouldLoadThreadStorageFiles = shouldLoadThreadStorageFileList({
    hasThread: thread !== undefined && thread.environmentId !== null,
    isSecondaryPanelOpen,
    secondaryTabs: fixedPanelTabsState.secondary.tabs,
  });
  const { threadStorageFiles } = useThreadStorageViewer({
    fileListEnabled: shouldLoadThreadStorageFiles,
    threadId,
  });
  const terminalsListQuery = useThreadTerminals(threadId, {
    enabled: isSecondaryPanelOpen,
  });
  const {
    activeBrowserTab,
    activeHostFileLineRange,
    activeHostFilePath,
    activeStorageFilePath,
    activeWorkspaceFilePath,
    browserTabs,
    clearActiveFileTabs,
    activateTab,
    closeTab,
    openTab,
    openPluginDetail,
    openPluginPanel,
    orderedSecondaryFileTabs,
    renamePluginDetailTab,
    reopenClosedTab,
    reorderTab,
    selectFileSearchResult,
    updateBrowserTab,
  } = useThreadFileTabs({
    panelStateId: threadId,
    syncThreadId: threadId,
    environmentId: thread?.environmentId,
    workEnvironmentIds: thread?.workEnvironmentIds,
    onCloseLastTab: secondaryPanelDrawerVisibility.closeDrawer,
    storageFiles: threadStorageFiles,
    terminalSessions: terminalsListQuery.data?.sessions,
  });
  const panelBrowser = usePanelBrowser({
    available: isDesktopBrowserAvailable(),
    browserTabs,
    isFocused,
    openTab,
    reveal: secondaryPanelDrawerVisibility.openDrawer,
  });
  const openBrowser = panelBrowser.open;
  const openBrowserUrl = panelBrowser.openUrl;
  const pluginFileOpeners = usePluginSlotKind("fileOpeners");
  const registeredThreadActions = usePluginSlotKind("threadPanelActions");
  useThreadOpenFileSignal({
    threadId,
    environmentId: thread?.environmentId,
    openTab,
  });
  const browserDeckThreadId = thread?.id ?? null;
  const browserDeckEnvironmentId = thread?.environmentId ?? null;
  const selectedBrowserTabId = activeBrowserTab?.id ?? null;
  const renderBrowserDeck = useCallback(
    ({
      canHandleBrowserCommands,
      canShowNativeBrowserView,
      onNativeFocus,
      activeBrowserTabId = selectedBrowserTabId,
    }: {
      canHandleBrowserCommands?: boolean;
      canShowNativeBrowserView: boolean;
      onNativeFocus?: () => void;
      activeBrowserTabId?: string | null;
    }) => {
      if (browserDeckThreadId === null) {
        return null;
      }
      return (
        <LazyBrowserTabDeck
          browserTabs={browserTabs}
          activeBrowserTabId={activeBrowserTabId}
          addressFocusRequest={panelBrowser.addressFocusRequest}
          onAddressFocusRequestConsumed={
            panelBrowser.handleAddressFocusRequestConsumed
          }
          environmentId={browserDeckEnvironmentId}
          canShowNativeBrowserView={canShowNativeBrowserView}
          canHandleBrowserCommands={canHandleBrowserCommands}
          onNativeFocus={onNativeFocus}
          threadId={browserDeckThreadId}
          onUpdate={updateBrowserTab}
          onOpenInNewTab={panelBrowser.open}
        />
      );
    },
    [
      selectedBrowserTabId,
      panelBrowser.addressFocusRequest,
      browserTabs,
      browserDeckEnvironmentId,
      browserDeckThreadId,
      panelBrowser.handleAddressFocusRequestConsumed,
      panelBrowser.open,
      updateBrowserTab,
    ],
  );
  const panelFiles = usePanelFiles({
    available: true,
    openTab,
    reveal: secondaryPanelDrawerVisibility.openDrawer,
    scope: {
      threadId: thread?.id ?? null,
      environmentId: thread?.environmentId ?? null,
      hostId: environment?.hostId ?? null,
      worktrees,
    },
  });
  const openLiveFilePreview = panelFiles.openFilePreview;
  const openNewTab = useCallback(() => {
    openTab({ kind: "new-tab" });
  }, [openTab]);
  useThreadTimelineSubscription(threadId, { enabled: timelineEnabled });
  const loadedTerminalSessions = terminalsListQuery.data?.sessions;
  const terminalSessions = loadedTerminalSessions ?? EMPTY_TERMINAL_SESSIONS;
  const terminalsById = useMemo(
    () => new Map(terminalSessions.map((session) => [session.id, session])),
    [terminalSessions],
  );
  const pendingTerminalIds = usePendingTerminalIds();
  const syncedOrderedSecondaryFileTabs = useMemo(
    () =>
      loadedTerminalSessions === undefined
        ? orderedSecondaryFileTabs
        : buildTerminalSyncedSecondaryFileTabs({
            orderedTabs: orderedSecondaryFileTabs,
            pendingTerminalIds,
            terminalSessions: loadedTerminalSessions,
          }),
    [loadedTerminalSessions, orderedSecondaryFileTabs, pendingTerminalIds],
  );
  const presentPanelTab = usePanelTabPresenter({
    tabs: syncedOrderedSecondaryFileTabs,
    terminalsById,
    pluginActions: registeredThreadActions,
    workspaceTags,
    onPluginDetailTitleResolved: renamePluginDetailTab,
  });
  useEffect(() => {
    if (terminalsListQuery.data === undefined) {
      return;
    }
    updateFixedPanelTabsState((state) =>
      syncTerminalTabsInFixedPanelState({
        pendingTerminalIds,
        state,
        terminalSessions,
      }),
    );
  }, [
    pendingTerminalIds,
    terminalSessions,
    terminalsListQuery.data,
    updateFixedPanelTabsState,
  ]);
  const hostsQuery = useHosts({
    enabled:
      hasThreadDetailBootstrapSettled &&
      thread?.environmentId !== null &&
      thread?.environmentId !== undefined,
  });
  const connectedHostIds = useMemo(
    () =>
      new Set(
        (hostsQuery.data ?? [])
          .filter((host) => host.status === "connected")
          .map((host) => host.id),
      ),
    [hostsQuery.data],
  );
  const resolvedThreadEnvironmentHost = useMemo(() => {
    const hosts = hostsQuery.data ?? [];
    const environmentHostId = environment?.hostId;
    if (!environmentHostId) return null;
    return hosts.find((host) => host.id === environmentHostId) ?? null;
  }, [environment?.hostId, hostsQuery.data]);
  const hasMultipleMachines =
    selectHosts(hostsQuery.data, "persistent").length > 1;
  const threadEnvironmentHost = isHostAmbiguous(
    hasMultipleMachines,
    resolvedThreadEnvironmentHost?.type ?? null,
  )
    ? resolvedThreadEnvironmentHost
    : null;
  const threadProviderInfo = useSystemProviderInfo(
    thread?.environmentId
      ? {
          enabled: true,
          environmentId: thread.environmentId,
          providerId: thread.providerId,
        }
      : {
          enabled: thread !== undefined,
          providerId: thread?.providerId,
        },
  );
  const threadProviderPluginId = threadProviderInfo?.pluginId ?? null;
  const threadProviderContextValue = useMemo(
    () => ({
      providerId: thread?.providerId ?? null,
      pluginId: threadProviderPluginId,
    }),
    [thread?.providerId, threadProviderPluginId],
  );
  const handleSelectionAddToChat = useThreadComposerAddToChat({
    id: thread?.id ?? "",
    projectId: thread?.projectId ?? projectId,
  });
  const opensMachineTerminal =
    thread?.environmentId === null && thread.workEnvironmentIds.length === 0;
  const machineTerminalHostsQuery = useHosts({
    enabled: hasThreadDetailBootstrapSettled && opensMachineTerminal,
  });
  const machineTerminalHosts = useMemo(
    () => selectHosts(machineTerminalHostsQuery.data, "persistent"),
    [machineTerminalHostsQuery.data],
  );
  const primaryHostId =
    useSystemConfig({ enabled: opensMachineTerminal }).data?.primaryHostId ??
    null;
  const [preferredTerminalHostId, setPreferredTerminalHostId] = useState<
    string | null
  >(null);
  const machineTerminalHost = opensMachineTerminal
    ? resolveTerminalHost({
        hosts: machineTerminalHosts,
        preferredHostId: preferredTerminalHostId,
        primaryHostId,
      })
    : null;
  const canCreateTerminal =
    thread?.environmentId === null
      ? pickedWorktree !== null || machineTerminalHost?.status === "connected"
      : !executionUnavailable &&
        thread?.environmentId !== undefined &&
        environment?.status === "ready" &&
        connectedHostIds.has(environment.hostId);
  const createThreadInEnvironment = useCreateThreadInEnvironment({
    projectId,
    environmentId: thread?.environmentId ?? "",
    sectionId: thread?.sectionId ?? null,
    pinned: thread?.pinnedAt != null,
  });
  const { providers: registeredEnvironmentProviders } =
    useSystemEnvironmentProviders();
  const { providers: registeredMachineProviders } = useSystemMachineProviders();
  const {
    closePanel: closeWorkspacePanel,
    openCompactDrawer,
    openStorageFile,
    openWorkspaceFile,
    togglePanel: toggleWorkspacePanel,
  } = useThreadSecondaryPanelVisibility({
    closePersistedPanel: closeThreadSecondaryPanel,
    drawerVisibility: secondaryPanelDrawerVisibility,
    isPersistedOpen: isPersistedSecondaryPanelOpen,
    isCompactViewport: renderSecondaryPanelAsDrawer,
    openPersistedPanel: setThreadSecondaryPanel,
    openPersistedStorageFile: panelFiles.openStorageFile,
    openPersistedWorkspaceFile: panelFiles.openWorkspaceFile,
    togglePersistedPanel: toggleDefaultPersistedSecondaryPanel,
  });
  const openPluginDetailTab = useCallback(
    (detail: { detailKey: string; title: string }) => {
      openPluginDetail(detail);
      openCompactDrawer();
    },
    [openCompactDrawer, openPluginDetail],
  );
  usePluginDetailTabOpener(openPluginDetailTab, isFocused);
  const openRegisteredFixedTab = useCallback(
    (entry: ThreadFixedTabEntry) => {
      clearActiveFileTabs();
      updateFixedPanelTabsState((current) => ({
        ...current,
        secondary: {
          ...current.secondary,
          isOpen: true,
          activeTabId: entry.tab.id,
          tabs: current.secondary.tabs.some((tab) => tab.id === entry.tab.id)
            ? current.secondary.tabs
            : [...current.secondary.tabs, entry.tab],
        },
      }));
      openCompactDrawer();
    },
    [clearActiveFileTabs, updateFixedPanelTabsState, openCompactDrawer],
  );
  const setFixedTabTarget = useSetFixedTabTarget();
  const panelDestinations = useMemo(
    () => [
      ...threadFixedTabs.entries.map((entry) => ({
        tab: entry.reference,
        panelTabId: () => entry.tab.id,
        open(target: JsonValue | undefined) {
          if (
            target !== undefined &&
            (threadId === undefined ||
              !setFixedTabTarget(
                getThreadFixedTabTargetKey(threadId, entry.reference),
                entry.slot.experimental_target,
                target,
              ))
          )
            return false;
          openRegisteredFixedTab(entry);
          return true;
        },
      })),
      ...threadFixedTabs.actions.map((action) =>
        createPanelActionDestination({
          action,
          openPluginPanel: (args) => {
            openPluginPanel(args);
            openCompactDrawer();
          },
        }),
      ),
    ],
    [
      threadFixedTabs.actions,
      threadFixedTabs.entries,
      openCompactDrawer,
      openPluginPanel,
      openRegisteredFixedTab,
      setFixedTabTarget,
      threadId,
    ],
  );
  const panel = useAppPanelController({
    activeTabId: isSecondaryPanelOpen ? activeFixedSecondaryTabId : null,
    close: closeWorkspacePanel,
    destinations: panelDestinations,
  });
  const toggleSecondaryPanel = useCallback(() => {
    if (isSecondaryPanelOpen) panel.close();
    else toggleWorkspacePanel();
  }, [isSecondaryPanelOpen, panel, toggleWorkspacePanel]);
  const surfaceHost = useAppNavigationHostRef();
  const pluginPanelActions = usePluginPanelActions({
    hostRef: surfaceHost,
    threadId,
    environmentId: threadTabEnvironmentId,
    actions: threadFixedTabs.actions,
  });
  const openThreadInfo = useCallback(
    () =>
      panel.openTab({
        tab: THREAD_INFO_FIXED_TAB_REFERENCE,
        availability: "fixed",
      }),
    [panel],
  );

  const handleActivateFileTab = useCallback(
    (tabId: string) => {
      activateTab(tabId);
      openCompactDrawer();
    },
    [activateTab, openCompactDrawer],
  );
  useDesktopBrowserReveal({
    threadId,
    isFocused,
    browserTabs,
    activateTab: handleActivateFileTab,
  });
  const [storedConversationCollapsed, setStoredConversationCollapsed] = useAtom(
    getThreadConversationCollapsedAtom(threadId),
  );
  const isConversationCollapsed = storedConversationCollapsed;
  const toggleConversationCollapse = useCallback(() => {
    setStoredConversationCollapsed((collapsed) => !collapsed);
  }, [setStoredConversationCollapsed]);
  const secondaryPanelFixedTabs = useMemo<
    readonly SecondaryPanelFixedTab[]
  >(() => {
    if (thread === undefined) return [];
    const order = new Map(
      fixedPanelTabsState.secondary.tabs.map((tab, index) => [tab.id, index]),
    );
    return [...threadFixedTabs.entries]
      .sort(
        (left, right) =>
          (order.get(left.tab.id) ?? Infinity) -
          (order.get(right.tab.id) ?? Infinity),
      )
      .map((entry) =>
        createThreadFixedTabDescriptor(
          entry,
          thread.id,
          threadTabEnvironment,
          (reference) => {
            panel.openTab({ tab: reference, availability: "fixed" });
          },
        ),
      );
  }, [
    threadTabEnvironment,
    fixedPanelTabsState.secondary.tabs,
    threadFixedTabs.entries,
    panel,
    thread,
  ]);
  const openAttachment = useCallback(
    (attachment: OpenAttachmentRequest) => {
      openTab({ kind: "attachment-file-preview", ...attachment });
      openCompactDrawer();
    },
    [openCompactDrawer, openTab],
  );
  const resolveMentionLink = useCallback<PromptMentionLinkResolver>(
    (resource) => {
      if (resource.kind === "thread") {
        const targetProjectId = resource.projectId ?? projectId;
        if (!targetProjectId) return null;
        return () =>
          navigateInPane({
            projectId: targetProjectId,
            threadId: resource.threadId,
          });
      }
      if (resource.kind === "project") {
        return () => navigate(getProjectComposeRoutePath(resource.projectId));
      }
      if (resource.kind === "attachment") {
        const attachmentProjectId = projectId;
        if (!attachmentProjectId) return null;
        return () =>
          openAttachment({
            name: resource.label,
            path: resource.path,
            projectId: attachmentProjectId,
          });
      }
      if (resource.kind !== "path" || resource.entryKind !== "file") {
        return null;
      }
      if (resource.source === "thread-storage") {
        return () =>
          openStorageFile({
            lineRange: null,
            path: resource.path,
          });
      }
      if (isAbsoluteHostPath(resource.path)) {
        const hostId = environment?.hostId;
        if (hostId === undefined) return null;
        return () =>
          openLiveFilePreview({
            target: { kind: "host", hostId, path: resource.path },
            location: null,
          });
      }
      if (!thread?.environmentId) return null;
      return () =>
        openWorkspaceFile({
          lineRange: null,
          path: resource.path,
          source: { kind: "working-tree" },
          statusLabel: null,
        });
    },
    [
      environment?.hostId,
      openAttachment,
      openLiveFilePreview,
      navigate,
      navigateInPane,
      openStorageFile,
      openWorkspaceFile,
      projectId,
      thread?.environmentId,
    ],
  );
  const handleOpenNewTab = useCallback(() => {
    openNewTab();
    openCompactDrawer();
    setShouldAutoFocusNewTab(true);
  }, [openCompactDrawer, openNewTab]);
  useAppCommandHandler("panel.newTab", () => {
    if (!isFocused) return false;
    handleOpenNewTab();
    return true;
  });
  useAppCommandHandler("panel.reopenClosedTab", () => {
    if (!isFocused || !reopenClosedTab()) return false;
    openCompactDrawer();
    return true;
  });
  useAppCommandHandler("file.quickOpen", () => {
    if (!isFocused) return false;
    if (isSecondaryPanelOpen && activeFixedSecondaryTab?.kind === "new-tab") {
      panel.close();
    } else {
      handleOpenNewTab();
    }
    return true;
  });
  useEffect(() => {
    if (!isFocused) {
      return;
    }
    const desktopInfo = getBbDesktopInfo();
    if (
      desktopInfo === null ||
      desktopInfo.onAppCommand !== undefined ||
      desktopInfo.onOpenNewTab === undefined
    ) {
      return;
    }
    return desktopInfo.onOpenNewTab(handleOpenNewTab);
  }, [handleOpenNewTab, isFocused]);
  const acceptsThreadTerminal = useCallback(
    (session: TerminalSession) => session.threadId === threadId,
    [threadId],
  );
  const terminalWorktreeId = followedWorktree?.id ?? null;
  const terminalMachineHostId =
    terminalWorktreeId === null ? (machineTerminalHost?.id ?? null) : null;
  const terminalCreateTarget = useMemo<TerminalCreateTarget | null>(
    () =>
      canCreateTerminal && threadId !== undefined
        ? {
            kind: "thread",
            threadId,
            ...(terminalWorktreeId !== null
              ? { environmentId: terminalWorktreeId }
              : terminalMachineHostId !== null
                ? { hostId: terminalMachineHostId }
                : {}),
          }
        : null,
    [canCreateTerminal, terminalMachineHostId, terminalWorktreeId, threadId],
  );
  const terminals = usePanelTerminals({
    panelStateId: threadId,
    syncThreadId: threadId,
    createTarget: terminalCreateTarget,
    isFocused,
    acceptsSession: acceptsThreadTerminal,
    tabsCarryTarget: false,
    reveal: openCompactDrawer,
    onCloseLastTab: secondaryPanelDrawerVisibility.closeDrawer,
  });
  const appNavigationCapabilities = useMemo(
    () => ({
      openFilePreview: openLiveFilePreview,
      panel,
      openTerminal: terminals.open,
    }),
    [openLiveFilePreview, panel, terminals.open],
  );
  const handleCloseWindowRequest = useCallback(() => {
    if (!isSecondaryPanelOpen) {
      return false;
    }
    if (
      activeFixedSecondaryTab !== null &&
      isSecondaryFileTab(activeFixedSecondaryTab)
    ) {
      if (activeFixedSecondaryTab.kind === "terminal") {
        terminals.close(activeFixedSecondaryTab.terminalId);
      } else {
        closeTab(activeFixedSecondaryTab.id);
      }
      return true;
    }
    return panel.close();
  }, [
    activeFixedSecondaryTab,
    panel,
    closeTab,
    isSecondaryPanelOpen,
    terminals,
  ]);
  useAppCommandHandler("panel.toggle", () => {
    if (!isFocused) return false;
    toggleSecondaryPanel();
    return true;
  });
  useAppCommandHandler("panel.fullScreen.toggle", () => {
    if (
      !isFocused ||
      !isSecondaryPanelOpen ||
      renderSecondaryPanelAsDrawer ||
      isPaneMaximized
    ) {
      return false;
    }
    toggleConversationCollapse();
    return true;
  });
  useAppCommandHandler("panel.close", () => {
    if (!isFocused) return false;
    return handleCloseWindowRequest();
  });
  useEffect(() => {
    if (!isFocused) {
      return;
    }
    const desktopInfo = getBbDesktopInfo();
    if (
      desktopInfo === null ||
      desktopInfo.onCloseWindowRequest === undefined
    ) {
      return;
    }
    return desktopInfo.onCloseWindowRequest(handleCloseWindowRequest);
  }, [handleCloseWindowRequest, isFocused]);
  const threadCheckoutDisplay =
    useEnvironmentCheckoutDisplay(threadEnvironmentId);
  const { isLocalDaemonHost } = useHostDaemon();
  const threadEnvironmentIsLocal = environment
    ? isLocalDaemonHost(environment.hostId)
    : false;
  const removedEnvironmentHostName =
    environment !== undefined && environment.hostLifecycle !== "active"
      ? (threadDetailBootstrapQuery.data?.environmentHostName ?? null)
      : null;
  const environmentDisplayHostContext = useMemo<EnvironmentDisplayHostContext>(
    () => ({
      locality: threadEnvironmentIsLocal ? "local" : "remote",
      identity: threadEnvironmentHost
        ? {
            name: threadEnvironmentHost.name,
            connected: threadEnvironmentHost.status === "connected",
          }
        : removedEnvironmentHostName
          ? {
              name: removedEnvironmentHostName,
              connected: false,
            }
          : null,
    }),
    [
      removedEnvironmentHostName,
      threadEnvironmentIsLocal,
      threadEnvironmentHost,
    ],
  );
  const workspacePreviewRootPath = environment?.path ?? null;
  const fileSearchRootPath =
    followedWorktree?.path ?? workspacePreviewRootPath ?? null;
  const fileSearchWorktree = useMemo(
    () =>
      followedWorktree === null
        ? null
        : { id: followedWorktree.id, hostId: followedWorktree.hostId },
    [followedWorktree],
  );
  const {
    openLink: openThreadLocalFileLink,
    openTargets: {
      canOpenPreferredDirectoryTarget,
      directoryOpenTargets,
      fileOpenTargets,
      openPathInDirectoryTarget,
      openPathInFileTarget,
      openPathInPreferredDirectoryTarget,
      preferredDirectoryTarget,
    },
    threadStorageRootPath,
  } = useThreadFileLinkOpener({
    environment,
    isHostless: thread?.environmentId === null,
    openFilePreview: openLiveFilePreview,
    threadId,
  });
  const handleOpenTimelineLocalFileLink = useCallback<
    typeof openThreadLocalFileLink
  >(
    (link, options) => {
      const intent = resolveWorktreeFileLink(worktrees, link);
      if (
        intent === null ||
        (runEnvironmentId !== null && intent.target.kind === "host")
      ) {
        return openThreadLocalFileLink(link, options);
      }
      openLiveFilePreview({ ...intent, ...options });
      return true;
    },
    [openLiveFilePreview, openThreadLocalFileLink, runEnvironmentId, worktrees],
  );
  const handleSelectFileSearchResult = useCallback(
    (selection: FileSearchSelection) => {
      selectFileSearchResult(
        selection.source === "host" && selection.hostId === undefined
          ? resolveThreadLocalFilePath({
              path: selection.path,
              threadStorage:
                threadStorageRootPath === null
                  ? null
                  : { rootPath: threadStorageRootPath },
              workspace:
                fileSearchRootPath === null
                  ? null
                  : { rootPath: fileSearchRootPath },
            })
          : selection,
        fileSearchWorktree,
      );
      openCompactDrawer();
    },
    [
      fileSearchRootPath,
      fileSearchWorktree,
      openCompactDrawer,
      selectFileSearchResult,
      threadStorageRootPath,
    ],
  );
  const handleOpenTimelineLink = useCallback<ThreadTimelineLinkHandler>(
    ({ href }) => openBrowserUrl(href),
    [openBrowserUrl],
  );
  const handleTimelineTitleAction = useThreadTimelineTitleActions({
    threadId,
    projectId,
    openThread: navigateInPane,
    environmentId: thread?.environmentId ?? null,
    panel,
    openFilePreview: openLiveFilePreview,
    openLocalFileLink: handleOpenTimelineLocalFileLink,
  });
  const workspaceFileEnvironmentId = thread?.environmentId ?? null;
  const environmentHostId = environment?.hostId ?? null;
  const workspaceFileRoot = useMemo<LiveFileRoot | null>(
    () =>
      workspaceFileEnvironmentId
        ? { kind: "workspace", environmentId: workspaceFileEnvironmentId }
        : null,
    [workspaceFileEnvironmentId],
  );
  const storageFileRoot = useMemo<LiveFileRoot>(
    () => ({ kind: "thread-storage", threadId }),
    [threadId],
  );
  const hostFileRoot = useMemo<LiveFileRoot | null>(
    () =>
      environmentHostId ? { kind: "host", hostId: environmentHostId } : null,
    [environmentHostId],
  );
  const canOpenWorkspaceFile =
    useLiveFileOpenTargets(workspaceFileRoot).canOpenExternally;
  const canOpenStorageFile =
    useLiveFileOpenTargets(storageFileRoot).canOpenExternally;
  const canOpenHostFile =
    useLiveFileOpenTargets(hostFileRoot).canOpenExternally;
  const { openFileExternally } = useAppNavigationHost();
  const handleOpenFileInEditor = useMemo(
    () =>
      buildOpenFileExternallyHandler({
        root: workspaceFileRoot,
        canOpenFileExternally: canOpenWorkspaceFile,
        openFileExternally,
        lineNumber: null,
      }),
    [canOpenWorkspaceFile, openFileExternally, workspaceFileRoot],
  );
  const handleOpenStorageFileInEditor = useMemo(
    () =>
      buildOpenFileExternallyHandler({
        root: storageFileRoot,
        canOpenFileExternally: canOpenStorageFile,
        openFileExternally,
        lineNumber: null,
      }),
    [canOpenStorageFile, openFileExternally, storageFileRoot],
  );
  const hostFileLineNumber = getFilePreviewLineRangeStart({
    lineRange: activeHostFileLineRange,
  });
  const handleOpenHostFileInEditor = useMemo(
    () =>
      buildOpenFileExternallyHandler({
        root: hostFileRoot,
        canOpenFileExternally: canOpenHostFile,
        openFileExternally,
        lineNumber: hostFileLineNumber,
      }),
    [canOpenHostFile, hostFileLineNumber, hostFileRoot, openFileExternally],
  );
  const workspaceOpenPath = executionUnavailable
    ? null
    : resolveThreadWorkspaceOpenPath({
        canOpenWorkspace: canOpenPreferredDirectoryTarget,
        environment,
        hasWorkspaceOpenTargets: directoryOpenTargets.length > 0,
      });
  useAppCommandHandler("workspace.openPreferred", () => {
    if (!isFocused) return false;
    if (activeWorkspaceFilePath && handleOpenFileInEditor) {
      handleOpenFileInEditor(activeWorkspaceFilePath);
      return true;
    }
    if (activeHostFilePath && handleOpenHostFileInEditor) {
      handleOpenHostFileInEditor(activeHostFilePath);
      return true;
    }
    if (activeStorageFilePath && handleOpenStorageFileInEditor) {
      handleOpenStorageFileInEditor(activeStorageFilePath);
      return true;
    }
    if (workspaceOpenPath && preferredDirectoryTarget) {
      void openPathInPreferredDirectoryTarget({
        lineNumber: null,
        path: workspaceOpenPath,
      });
      return true;
    }
    return false;
  });
  const getLocalFileContextMenuItems = useCallback(
    (link: ThreadTimelineLocalFileLink) => {
      const matching =
        getFileOpenerClaim(pluginFileOpeners, link.path)?.claimants ?? [];
      const lineNumber = getFilePreviewLineRangeStart({
        lineRange: link.lineRange,
      });
      const openTargetItems = fileOpenTargets.map((target) => ({
        id: `open-target:${target.id}`,
        label: buildOpenTargetMenuItemLabel(target),
        onSelect: () => {
          void openPathInFileTarget({
            lineNumber,
            path: link.path,
            rememberTarget: false,
            targetId: target.id,
          });
        },
      }));
      const items: MarkdownLocalFileContextMenuItem[] = [];
      if (openTargetItems.length > 0) {
        items.push({
          id: "open-in",
          items: openTargetItems,
          label: "Open in",
          type: "submenu",
        });
      }
      if (matching.length > 0) {
        if (items.length > 0) {
          items.push({ id: "open-with-separator", type: "separator" });
        }
        items.push(
          {
            id: "builtin",
            label: "Open with built-in preview",
            onSelect: () => {
              handleOpenTimelineLocalFileLink(link, { viewer: "builtin" });
            },
          },
          ...matching.map((opener) => ({
            id: `${opener.pluginId}:${opener.id}`,
            label: `Open with ${opener.title}`,
            onSelect: () => {
              handleOpenTimelineLocalFileLink(link, {
                viewer: { pluginId: opener.pluginId, openerId: opener.id },
              });
            },
          })),
        );
      }
      if (items.length > 0) {
        items.push({ id: "copy-separator", type: "separator" });
      }
      items.push(
        {
          id: "copy-path",
          label: "Copy file path",
          onSelect: () => {
            void copyToClipboardWithToast(link.path, {
              successMessage: "File path copied",
              errorMessage: "Failed to copy file path",
            });
          },
        },
        {
          id: "copy-name",
          label: "Copy file name",
          onSelect: () => {
            void copyToClipboardWithToast(getFileBasename(link.path), {
              successMessage: "File name copied",
              errorMessage: "Failed to copy file name",
            });
          },
        },
      );
      return items;
    },
    [
      fileOpenTargets,
      handleOpenTimelineLocalFileLink,
      openPathInFileTarget,
      pluginFileOpeners,
    ],
  );
  const loadedThreadEnvironmentId = thread?.environmentId;
  const handleOpenFilePreview = useCallback<OpenFilePreviewHandler>(
    (relativePath) => {
      if (
        loadedThreadEnvironmentId === null ||
        loadedThreadEnvironmentId === undefined
      ) {
        return;
      }
      openLiveFilePreview({
        target: {
          kind: "workspace",
          environmentId: loadedThreadEnvironmentId,
          path: relativePath,
        },
        location: null,
      });
    },
    [openLiveFilePreview, loadedThreadEnvironmentId],
  );

  if (threadQueryState.status === "loading") {
    return (
      <RouteLoadingSkeleton isBoundedPane={isBoundedPane} variant="thread">
        <ThreadTimelineLoadingSkeleton />
      </RouteLoadingSkeleton>
    );
  }
  if (!thread || thread.projectId !== projectId) {
    return (
      <PageShell contentClassName="min-h-full items-center justify-center">
        <p className="py-12 text-center text-sm text-destructive">
          {error ? "Failed to load thread." : "Not found"}
        </p>
      </PageShell>
    );
  }
  const threadEnvironmentProviderLookup = findEnvironmentDisplayProvider(
    registeredEnvironmentProviders,
    environment?.environmentProviderId ?? null,
  );
  const threadEnvironmentDisplay = environment
    ? formatEnvironmentDisplay({
        environment,
        host: environmentDisplayHostContext,
        providerLookup: threadEnvironmentProviderLookup,
      })
    : undefined;
  const composerEnvironmentChrome = threadEnvironmentDisplay
    ? getEnvironmentSummaryChrome({
        display: threadEnvironmentDisplay,
        providerLookup: threadEnvironmentProviderLookup,
        hasMultipleMachines,
        host: resolvedThreadEnvironmentHost,
        machineProviders: registeredMachineProviders,
      })
    : undefined;
  const onCreateNewThreadInEnvironment =
    reusesEnvironment && projectId ? createThreadInEnvironment : null;
  const threadTitle = getThreadDisplayTitle(thread);
  const responsiveWorkspaceActions: PluginThreadActionsInlineItem[] = [];
  if (workspaceOpenPath && preferredDirectoryTarget) {
    const openWorkspaceInTarget = async (targetId: string): Promise<void> => {
      const target = directoryOpenTargets.find(
        (candidate) => candidate.id === targetId,
      );
      if (target === undefined || target.id === preferredDirectoryTarget.id) {
        await openPathInPreferredDirectoryTarget({
          lineNumber: null,
          path: workspaceOpenPath,
        });
        return;
      }
      await openPathInDirectoryTarget({
        lineNumber: null,
        path: workspaceOpenPath,
        rememberTarget: true,
        targetId: target.id,
      });
    };
    responsiveWorkspaceActions.push({
      key: "workspace/preferred",
      group: THREAD_HEADER_ACTIONS_GROUP,
      action: {
        icon: "FolderOpen",
        label: `Open folder in ${preferredDirectoryTarget.label}`,
        run: () => openWorkspaceInTarget(preferredDirectoryTarget.id),
      },
    });
    if (directoryOpenTargets.length > 1)
      responsiveWorkspaceActions.push({
        key: "workspace/choose",
        group: THREAD_HEADER_ACTIONS_GROUP,
        action: {
          icon: "FolderOpen",
          label: "Open folder in…",
          choices: {
            items: directoryOpenTargets.map((target) => ({
              id: target.id,
              label: target.label,
              selected: target.id === preferredDirectoryTarget.id,
            })),
          },
          run: ({ value }) =>
            openWorkspaceInTarget(value ?? preferredDirectoryTarget.id),
        },
      });
  }
  const workspaceOpenButton =
    workspaceOpenPath && preferredDirectoryTarget ? (
      <ThreadWorkspaceOpenButton
        preferredTarget={preferredDirectoryTarget}
        targets={directoryOpenTargets}
        onOpenPreferredTarget={async () => {
          await openPathInPreferredDirectoryTarget({
            lineNumber: null,
            path: workspaceOpenPath,
          });
        }}
        onOpenTarget={async (targetId) => {
          await openPathInDirectoryTarget({
            lineNumber: null,
            path: workspaceOpenPath,
            rememberTarget: true,
            targetId,
          });
        }}
      />
    ) : undefined;
  const timelineHeader = (
    <>
      <ThreadDetailHeader
        actionsMenu={({
          includeResponsiveActions,
          headerActions,
          requestRename,
          onCloseAutoFocus,
        }) => (
          <ThreadActionsMenu
            thread={thread}
            trigger={(triggerProps) => (
              <Button
                {...triggerProps}
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  triggerProps.className,
                  "rounded-md p-0",
                  "data-[state=open]:bg-state-active data-[state=open]:text-foreground",
                  HEADER_ICON_BUTTON_CLASS,
                )}
                aria-label="Thread actions"
                onClick={(event) => {
                  triggerProps.onClick?.(event);
                  event.stopPropagation();
                }}
              >
                <Icon
                  name="MoreHorizontal"
                  className={COARSE_POINTER_ICON_SIZE_CLASS}
                />
              </Button>
            )}
            inline={
              includeResponsiveActions
                ? [
                    ...responsiveWorkspaceActions,
                    ...headerActions.map(
                      ({ key, action }): PluginThreadActionsInlineItem => ({
                        key,
                        group: THREAD_HEADER_ACTIONS_GROUP,
                        action: { ...action, run: () => action.run() },
                      }),
                    ),
                  ]
                : []
            }
            requestRename={requestRename}
            onCloseAutoFocus={onCloseAutoFocus}
          />
        )}
        environmentId={thread.environmentId ?? null}
        isSecondaryPanelOpen={isSecondaryPanelOpen}
        onClosePane={onRequestClose ?? undefined}
        onToggleSecondaryPanel={toggleSecondaryPanel}
        pluginActions={
          <PluginThreadHeaderActions
            threadId={thread.id}
            projectId={thread.projectId}
          />
        }
        thread={thread}
        threadTitle={threadTitle}
        contextCardButton={<ThreadContextCardHeaderButton />}
        workspaceOpenButton={workspaceOpenButton}
      />
      <PluginThreadHeaderRows
        threadId={thread.id}
        projectId={thread.projectId}
        environmentId={thread.environmentId ?? null}
      />
    </>
  );
  const threadScreen = (
    <ThreadScreen
      composer={{
        environmentCheckout: threadCheckoutDisplay,
        environmentChrome: composerEnvironmentChrome,
        contextEnvironmentId: threadTabEnvironmentId,
        focusRequest: null,
        onCreateNewThreadInEnvironment,
        onOpenThreadInfo: openThreadInfo,
        permissionPolicy: "editable",
      }}
      environment={environment ?? null}
      presentation={THREAD_DETAIL_SCREEN_PRESENTATION}
      projectId={projectId}
      resolveMentionLink={resolveMentionLink}
      thread={thread}
      timelineEnabled={timelineEnabled}
      timelineHost={{
        environmentHostName: threadEnvironmentHost?.name ?? null,
        instanceMessageActions: NO_INSTANCE_MESSAGE_ACTIONS,
        leadingContent: null,
        messageActionSurface: "thread-view",
        onTitleAction: handleTimelineTitleAction,
        unreadDividerAutoScroll: unreadDividerState.autoScroll,
        unreadDividerPlacement: unreadDividerState.placement,
      }}
    />
  );
  const renderSecondaryTabContent = (
    tab: SecondaryFileFixedPanelTab,
  ): ReactNode => {
    switch (tab.kind) {
      case "plugin-detail":
        return <PluginDetailTabContent detailKey={tab.detailKey} />;
      case "browser":
        return null;
      case "terminal":
        return (
          <LazyThreadTerminalPanel
            autoFocus={
              tab.id === activeFixedSecondaryTabId &&
              tab.terminalId === terminals.autoFocusTerminalId
            }
            isPanelOpen={isSecondaryPanelOpen}
            isPanelPersistedOpen={isPersistedSecondaryPanelOpen}
            onAutoFocusHandled={terminals.handleAutoFocusHandled}
            onCloseStart={() => terminals.close(tab.terminalId)}
            onOpenLink={handleOpenTimelineLink}
            onRetryStart={() => terminals.retryStart(tab.terminalId)}
            onSelectionAddToChat={handleSelectionAddToChat}
            target={{ kind: "thread", threadId: thread.id }}
            terminalId={tab.terminalId}
          />
        );
      case "new-tab":
        return (
          <LazyNewTabPage
            autoFocus={
              tab.id === activeFixedSecondaryTabId && shouldAutoFocusNewTab
            }
            projectId={projectId ?? undefined}
            environmentId={
              followedWorktree?.id ??
              thread.environmentId ??
              pickedWorktree?.id ??
              null
            }
            header={
              worktrees.length > 1 ? (
                <WorktreePicker
                  onChange={setPickedWorktreeId}
                  selectedId={pickedWorktree?.id ?? null}
                  worktrees={worktrees}
                />
              ) : undefined
            }
            hostPathHostId={
              followedWorktree?.hostId ??
              environment?.hostId ??
              pickedWorktree?.hostId ??
              null
            }
            currentThreadId={thread.id}
            worktrees={worktrees}
            onAutoFocusHandled={handleNewTabAutoFocusHandled}
            onSelect={handleSelectFileSearchResult}
            onOpenBrowser={() => {
              activateTab(tab.id);
              openBrowser?.();
            }}
            onStartTerminal={
              canCreateTerminal
                ? () => {
                    activateTab(tab.id);
                    terminals.start();
                  }
                : undefined
            }
            startTerminalTrailing={
              opensMachineTerminal ? (
                <TerminalHostSelector
                  hosts={machineTerminalHosts}
                  isLoading={machineTerminalHostsQuery.isLoading}
                  onChange={setPreferredTerminalHostId}
                  selectedHostId={machineTerminalHost?.id ?? null}
                />
              ) : worktrees.length > 1 && pickedWorktree !== null ? (
                <span
                  data-start-terminal-worktree=""
                  className="min-w-0 truncate text-xs text-muted-foreground"
                >
                  in {pickedWorktree.tag}
                </span>
              ) : undefined
            }
            pluginActions={pluginPanelActions}
          />
        );
      case "workspace-file-preview": {
        const copyPath = resolveAbsoluteFilePath({
          path: tab.path,
          rootPath:
            worktrees.find((worktree) => worktree.id === tab.environmentId)
              ?.path ?? workspacePreviewRootPath,
        });
        return (
          <LazyWorkspaceFilePreviewTabContent
            activePath={tab.path}
            copyPath={copyPath}
            environmentId={tab.environmentId}
            isPanelOpen={isSecondaryPanelOpen}
            lineRange={tab.lineRange}
            onOpenInEditor={handleOpenFileInEditor}
            onSelectionAddToChat={handleSelectionAddToChat}
            source={tab.source}
            threadId={thread.id}
          />
        );
      }
      case "host-file-preview": {
        if (
          thread.environmentId === null &&
          tab.environmentId === null &&
          tab.hostId !== null
        ) {
          return (
            <LazyHostScopedFilePreviewTabContent
              activePath={tab.path}
              hostId={tab.hostId}
              isPanelOpen={isSecondaryPanelOpen}
              lineRange={tab.lineRange}
              onSelectionAddToChat={handleSelectionAddToChat}
              onSwitchHost={(hostId) => {
                openLiveFilePreview({
                  target: { kind: "host", hostId, path: tab.path },
                  location: toFileOpenLocation(tab.lineRange),
                });
                closeTab(tab.id);
              }}
            />
          );
        }
        return (
          <LazyHostFilePreviewTabContent
            activePath={tab.path}
            copyPath={tab.path}
            environmentId={tab.environmentId}
            isPanelOpen={isSecondaryPanelOpen}
            lineRange={tab.lineRange}
            onOpenInEditor={handleOpenHostFileInEditor}
            onSelectionAddToChat={handleSelectionAddToChat}
            threadId={thread.id}
          />
        );
      }
      case "attachment-file-preview":
        return (
          <LazyAttachmentFilePreviewTabContent
            isPanelOpen={isSecondaryPanelOpen}
            name={tab.name}
            onSelectionAddToChat={handleSelectionAddToChat}
            path={tab.path}
            projectId={tab.projectId}
          />
        );
      case "thread-storage-file-preview": {
        const copyPath = resolveAbsoluteFilePath({
          path: tab.path,
          rootPath: threadStorageRootPath,
        });
        return (
          <LazyThreadStorageFilePreviewTabContent
            activePath={tab.path}
            copyPath={copyPath}
            isPanelOpen={isSecondaryPanelOpen}
            lineRange={tab.lineRange}
            onOpenInEditor={handleOpenStorageFileInEditor}
            onSelectionAddToChat={handleSelectionAddToChat}
            threadId={thread.id}
          />
        );
      }
      case "plugin-panel": {
        const originalTab = createFileOpenerOriginalTab(tab);
        const fileOpenerOriginal =
          originalTab === null
            ? undefined
            : renderSecondaryTabContent(originalTab);
        return (
          <PluginPanelTabContent
            tab={tab}
            context={{
              kind: "thread",
              threadId: thread.id,
              environment: threadTabEnvironment,
            }}
            fileOpenerOriginal={fileOpenerOriginal}
          />
        );
      }
    }
  };
  const panelTabs: readonly SecondaryPanelRenderableTab[] =
    syncedOrderedSecondaryFileTabs.map((tab): SecondaryPanelRenderableTab => ({
      ...presentPanelTab(tab),
      tab,
      renderContent: () => renderSecondaryTabContent(tab),
      onSelect:
        tab.kind === "terminal"
          ? () => terminals.select(tab.terminalId)
          : () => handleActivateFileTab(tab.id),
      onClose:
        tab.kind === "terminal"
          ? () => terminals.close(tab.terminalId)
          : () => closeTab(tab.id),
    }));
  const threadDetailContent = (
    <MarkdownLocalFileContextMenuContext.Provider
      value={getLocalFileContextMenuItems}
    >
      <BrowserTabLifecycleObserver
        browserTabs={browserTabs}
        threadId={thread.id}
      />
      <ThreadTimelineNavigationProvider
        environmentId={thread.environmentId}
        hostId={environment?.hostId ?? null}
        onOpenLocalFileLink={handleOpenTimelineLocalFileLink}
        resolveMentionLink={resolveMentionLink}
        threadId={thread.id}
        workspaceRootPath={environment?.path ?? undefined}
      >
        <UrlOpenRoutingProvider openInAppBrowser={openBrowser}>
          <AppNavigationSurfaceProvider
            capabilities={appNavigationCapabilities}
            isFocused={isFocused}
          >
            <AppNavigationHostCapture hostRef={surfaceHost} />
            <AppPanelTabsPublisher
              publish={panel.publishTabs}
              activeTabId={activeFixedSecondaryTabId}
              actionContext={THREAD_TAB_CONTEXT}
              fixedTabs={secondaryPanelFixedTabs}
              isOpen={isSecondaryPanelOpen}
              tabs={panelTabs}
            />
            {threadFixedTabs.observers}
            <ThreadDetailSecondaryContent
              header={timelineHeader}
              main={threadScreen}
              threadId={thread.id}
              environment={threadTabEnvironment}
              isSecondaryPanelOpen={isSecondaryPanelOpen}
              isConversationCollapsed={isConversationCollapsed}
              isBoundedPane={isBoundedPane}
              onToggleSecondaryPanel={toggleSecondaryPanel}
              onToggleConversationCollapse={toggleConversationCollapse}
              renderHostedPanel={(panel) => (
                <MarkdownLocalFileContextMenuContext.Provider
                  value={getLocalFileContextMenuItems}
                >
                  <MarkdownLocalFileOpenTargetsContext.Provider
                    value={fileOpenTargets}
                  >
                    <UrlOpenRoutingProvider openInAppBrowser={openBrowser}>
                      {panel}
                    </UrlOpenRoutingProvider>
                  </MarkdownLocalFileOpenTargetsContext.Provider>
                </MarkdownLocalFileContextMenuContext.Provider>
              )}
              secondaryPanel={{
                canNavigateTabs: isFocused,
                activeTab: activeFixedSecondaryTab,
                areFixedTabsReady: threadFixedTabs.isReady,
                environmentId: thread.environmentId ?? undefined,
                workspaceRootPath: environment?.path,
                tabs: panelTabs,
                fixedTabs: secondaryPanelFixedTabs,
                splitPanelStateId: thread.id,
                renderBrowserDeck,
                isOpen: isSecondaryPanelOpen,
                showFullScreenShortcut: true,
                onClose: panel.close,
                onCollapse: panel.close,
                onOpenFileInEditor: handleOpenFileInEditor,
                onTabReorder: reorderTab,
                onOpenNewTab: handleOpenNewTab,
                onOpenFilePreview: handleOpenFilePreview,
                onSelectionAddToChat: handleSelectionAddToChat,
                onPanelFocus: touchFixedPanelTabsState,
              }}
            />
          </AppNavigationSurfaceProvider>
        </UrlOpenRoutingProvider>
      </ThreadTimelineNavigationProvider>
    </MarkdownLocalFileContextMenuContext.Provider>
  );
  return (
    <>
      <PaneThreadActionCommandHandler thread={thread} />
      <ThreadProviderContext.Provider value={threadProviderContextValue}>
        <MarkdownLocalFileOpenTargetsContext.Provider value={fileOpenTargets}>
          <AttachmentOpenerContext.Provider value={openAttachment}>
            <SelectionAddToChatContext.Provider
              value={handleSelectionAddToChat}
            >
              <ThreadContextCardProvider
                enabled={threadContextCardEnabled}
                coreItems={CORE_THREAD_CONTEXT_ITEMS}
                threadId={thread.id}
                projectId={thread.projectId}
                environment={
                  thread.environmentId === null
                    ? null
                    : { id: thread.environmentId }
                }
              >
                {threadDetailContent}
              </ThreadContextCardProvider>
            </SelectionAddToChatContext.Provider>
          </AttachmentOpenerContext.Provider>
        </MarkdownLocalFileOpenTargetsContext.Provider>
      </ThreadProviderContext.Provider>
    </>
  );
}
