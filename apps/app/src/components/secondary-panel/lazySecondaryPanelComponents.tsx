import { defineSplit, SplitLoadFailure } from "@/lib/define-split";
import {
  useContext,
  useEffect,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useAtomValue } from "jotai";
import { Panel } from "react-resizable-panels";
import { cn } from "@bb/shared-ui/lib/utils";
import { preloadTerminalModules } from "@/components/thread/terminal/terminal-modules";
import { CHROME_ROW_HEIGHT_CLASS } from "@/lib/bb-desktop";
import { CORE_PLUGIN_ID } from "@bb/domain";
import type { ExperimentalThreadTabProps } from "@get-bb/plugin-sdk";
import { FilePreviewLoading } from "./FilePreviewChrome";
import { ThreadInfo, ThreadInfoSkeleton } from "./info/ThreadInfo";
import { SecondaryPanelContentSkeleton } from "./SecondaryPanelContentSkeleton";
import {
  getPanelCollapseTransitionClass,
  usePanelCollapseTransitionsReadyContext,
} from "./panelTransitionTokens";
import {
  CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";
import { SecondaryPanelWidthPercentAtomContext } from "./threadSecondaryPanelAtoms";

type ThreadSecondaryPanelModule = typeof import("./ThreadSecondaryPanel");

interface ThreadSecondaryPanelInlinePlaceholderProps {
  isOpen: boolean;
  isConversationCollapsed: boolean;
  resizablePanelId: string | undefined;
  children?: ReactNode;
}

function ThreadSecondaryPanelInlinePlaceholder({
  isOpen,
  isConversationCollapsed,
  resizablePanelId,
  children,
}: ThreadSecondaryPanelInlinePlaceholderProps) {
  const transitionsReady = usePanelCollapseTransitionsReadyContext();
  const minimumSize = useSecondaryPanelMinimum();
  const persistedWidthPercent = useAtomValue(
    useContext(SecondaryPanelWidthPercentAtomContext),
  );
  return (
    <Panel
      id={resizablePanelId}
      collapsible
      collapsedSize={0}
      defaultSize={
        isOpen
          ? isConversationCollapsed
            ? CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT
            : persistedWidthPercent
          : 0
      }
      minSize={(1 - minimumSize.max) * 100}
      maxSize={isConversationCollapsed ? 100 : (1 - minimumSize.min) * 100}
      order={2}
      style={{ overflow: "clip" }}
      className={cn(
        "relative min-w-0 transition-[flex-grow,flex-basis]",
        getPanelCollapseTransitionClass(transitionsReady),
        isOpen && !isConversationCollapsed && "border-l border-border-seam",
      )}
      data-testid="thread-secondary-panel-placeholder"
    >
      {isOpen ? (
        <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background pt-12">
          {children ?? <SecondaryPanelContentSkeleton />}
        </div>
      ) : null}
    </Panel>
  );
}

function ThreadSecondaryPanelPlaceholderContent({
  activeTab,
  threadInfo,
}: Pick<LazyThreadSecondaryPanelProps, "activeTab" | "threadInfo">) {
  const showsThreadInfo =
    activeTab?.kind === "thread-info" ||
    (activeTab?.kind === "plugin-fixed" &&
      activeTab.pluginId === CORE_PLUGIN_ID &&
      activeTab.tabId === "info");
  if (showsThreadInfo) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {threadInfo === null ? (
          <ThreadInfoSkeleton />
        ) : (
          <ThreadInfo {...threadInfo} />
        )}
      </div>
    );
  }
  switch (activeTab?.kind) {
    case "workspace-file-preview":
    case "host-file-preview":
    case "thread-storage-file-preview":
      return <FilePreviewLoading path={activeTab.path} copyPath={null} />;
    case "git-diff":
    case "plugin-fixed":
    case "plugin-page-fixed":
    case "plugin-panel":
    case "plugin-detail":
      return null;
    default:
      return <SecondaryPanelContentSkeleton />;
  }
}

export function ThreadSecondaryPanelDrawerPlaceholder({
  activeTab,
  threadInfo,
}: Pick<LazyThreadSecondaryPanelProps, "activeTab" | "threadInfo">) {
  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-sidebar"
      data-testid="thread-secondary-panel-drawer-placeholder"
    >
      <div aria-hidden className={cn("shrink-0", CHROME_ROW_HEIGHT_CLASS)} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ThreadSecondaryPanelPlaceholderContent
          activeTab={activeTab}
          threadInfo={threadInfo}
        />
      </div>
    </div>
  );
}

type LazyThreadSecondaryPanelProps = ComponentProps<
  ThreadSecondaryPanelModule["ThreadSecondaryPanel"]
> & {
  drawerFallback: ReactNode;
  threadInfo: ExperimentalThreadTabProps | null;
};

const ThreadSecondaryPanelSplit = defineSplit<LazyThreadSecondaryPanelProps>({
  id: "thread-secondary-panel",
  load: () =>
    import("./ThreadSecondaryPanel").then(
      (module) => module.ThreadSecondaryPanel,
    ),
  loading: ({ drawerFallback, ...props }) =>
    props.renderAsDrawer ? (
      drawerFallback
    ) : (
      <ThreadSecondaryPanelInlinePlaceholder
        isOpen={props.isOpen}
        isConversationCollapsed={props.isConversationCollapsed}
        resizablePanelId={props.resizablePanelId}
      >
        <ThreadSecondaryPanelPlaceholderContent
          activeTab={props.activeTab}
          threadInfo={props.threadInfo}
        />
      </ThreadSecondaryPanelInlinePlaceholder>
    ),
  error: (props) =>
    props.renderAsDrawer ? (
      <SplitLoadFailure retry={props.retry} />
    ) : (
      <ThreadSecondaryPanelInlinePlaceholder
        isOpen={props.isOpen}
        isConversationCollapsed={props.isConversationCollapsed}
        resizablePanelId={props.resizablePanelId}
      >
        <SplitLoadFailure retry={props.retry} />
      </ThreadSecondaryPanelInlinePlaceholder>
    ),
  unmounted: (props) =>
    props.renderAsDrawer ? null : (
      <ThreadSecondaryPanelInlinePlaceholder
        isOpen={false}
        isConversationCollapsed={props.isConversationCollapsed}
        resizablePanelId={props.resizablePanelId}
      />
    ),
  mountWhen: (props) => props.isOpen,
  keepMounted: true,
  tier: "preload",
});

// Allow the 220 ms panel transition and a paint before speculative imports.
const PANEL_CONTENT_WARMUP_DELAY_MS = 250;

export const LazyThreadSecondaryPanel = Object.assign(
  function ThreadSecondaryPanelWithTabWarmup(
    props: LazyThreadSecondaryPanelProps,
  ) {
    useEffect(() => {
      if (
        !props.isOpen ||
        panelContentSplits.every((split) => split.isLoaded())
      )
        return;

      let idle: number | undefined;
      const warm = () => {
        idle = undefined;
        for (const split of panelContentSplits) void split.preload();
      };
      const delay = window.setTimeout(() => {
        if (typeof window.requestIdleCallback === "function") {
          idle = window.requestIdleCallback(warm, { timeout: 1000 });
        } else {
          warm();
        }
      }, PANEL_CONTENT_WARMUP_DELAY_MS);

      return () => {
        window.clearTimeout(delay);
        if (idle !== undefined) window.cancelIdleCallback(idle);
      };
    }, [props.isOpen]);
    return <ThreadSecondaryPanelSplit {...props} />;
  },
  ThreadSecondaryPanelSplit,
);

export function preloadThreadSecondaryPanel(): void {
  void LazyThreadSecondaryPanel.preload();
}

export const LazyThreadTerminalPanel = defineSplit({
  id: "thread-terminal-panel",
  load: () => {
    preloadTerminalModules();
    return import("@/components/thread/terminal/ThreadTerminalPanel").then(
      (module) => module.ThreadTerminalPanel,
    );
  },
  loading: () => (
    <div role="status" aria-label="Loading terminal">
      <SecondaryPanelContentSkeleton />
    </div>
  ),
  tier: "intent",
});

export const LazyBrowserTabDeck = defineSplit({
  id: "browser-tab-deck",
  load: () =>
    import("./BrowserTabDeck").then((module) => module.BrowserTabDeck),
  loading: () => null,
  error: (props) =>
    props.activeBrowserTabId === null ? null : (
      <SplitLoadFailure retry={props.retry} />
    ),
  mountWhen: (props) => props.activeBrowserTabId !== null,
  keepMounted: true,
  tier: "intent",
});

export const LazyNewTabPage = defineSplit({
  id: "new-tab-page",
  load: () => import("./NewTabPage").then((module) => module.NewTabPage),
  loading: () => (
    <div role="status" aria-label="Loading new tab">
      <SecondaryPanelContentSkeleton />
    </div>
  ),
  tier: "intent",
});

export const LazyFilePreview = defineSplit({
  id: "file-preview",
  load: () => import("./FilePreview").then((module) => module.FilePreview),
  loading: ({ path, copyPath, headerMode }) => (
    <FilePreviewLoading
      path={path}
      copyPath={copyPath ?? null}
      showHeader={(headerMode ?? "file") === "file"}
    />
  ),
  tier: "intent",
});

export const LazyWorkspaceFilePreviewTabContent = defineSplit({
  id: "workspace-file-preview-tab",
  load: () =>
    import("./ThreadSecondaryPanelTabContent").then(
      (module) => module.WorkspaceFilePreviewTabContent,
    ),
  loading: ({ activePath, copyPath }) => (
    <FilePreviewLoading path={activePath} copyPath={copyPath ?? null} />
  ),
  tier: "preload",
});

export const LazyHostFilePreviewTabContent = defineSplit({
  id: "host-file-preview-tab",
  load: () =>
    import("./ThreadSecondaryPanelTabContent").then(
      (module) => module.HostFilePreviewTabContent,
    ),
  loading: ({ activePath, copyPath }) => (
    <FilePreviewLoading path={activePath} copyPath={copyPath ?? null} />
  ),
  tier: "preload",
});

export const LazyHostScopedFilePreviewTabContent = defineSplit({
  id: "host-scoped-file-preview-tab",
  load: () =>
    import("./ThreadSecondaryPanelTabContent").then(
      (module) => module.HostScopedFilePreviewTabContent,
    ),
  loading: ({ activePath }) => (
    <FilePreviewLoading path={activePath} copyPath={activePath} />
  ),
  tier: "preload",
});

export const LazyProjectFilePreviewTabContent = defineSplit({
  id: "project-file-preview-tab",
  load: () =>
    import("./ThreadSecondaryPanelTabContent").then(
      (module) => module.ProjectFilePreviewTabContent,
    ),
  loading: ({ activePath, copyPath }) => (
    <FilePreviewLoading path={activePath} copyPath={copyPath ?? null} />
  ),
  tier: "preload",
});

export const LazyThreadStorageFilePreviewTabContent = defineSplit({
  id: "thread-storage-file-preview-tab",
  load: () =>
    import("./ThreadSecondaryPanelTabContent").then(
      (module) => module.ThreadStorageFilePreviewTabContent,
    ),
  loading: ({ activePath, copyPath }) => (
    <FilePreviewLoading path={activePath} copyPath={copyPath ?? null} />
  ),
  tier: "preload",
});

export const LazyAttachmentFilePreviewTabContent = defineSplit({
  id: "attachment-file-preview-tab",
  load: () =>
    import("./ThreadSecondaryPanelTabContent").then(
      (module) => module.AttachmentFilePreviewTabContent,
    ),
  loading: ({ name }) => <FilePreviewLoading path={name} copyPath={null} />,
  tier: "intent",
});

// The terminal split starts xterm imports, so it is not speculative.
const panelContentSplits = [
  LazyBrowserTabDeck,
  LazyNewTabPage,
  LazyFilePreview,
  LazyWorkspaceFilePreviewTabContent,
  LazyHostFilePreviewTabContent,
  LazyHostScopedFilePreviewTabContent,
  LazyProjectFilePreviewTabContent,
  LazyThreadStorageFilePreviewTabContent,
  LazyAttachmentFilePreviewTabContent,
];
