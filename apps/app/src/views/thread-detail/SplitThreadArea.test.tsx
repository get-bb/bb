// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createStore, Provider as JotaiProvider, useStore } from "jotai";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import type { BbDesktopInfo } from "@bb/desktop-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  DIM_INACTIVE_SPLITS_STORAGE_KEY,
  dimInactiveSplitsAtom,
  maximizedPaneIdAtom,
  splitLayoutAtom,
} from "@/lib/split-layout/atoms";
import { openThread } from "@/lib/split-layout/openThread";
import { wsManager } from "@/lib/ws";
import {
  listPanes,
  movePane,
  serializeSplitLayout,
  SPLIT_LAYOUT_STORAGE_KEY,
} from "@/lib/split-layout";
import type { LayoutNode, PaneContent, SplitLayout } from "@/lib/split-layout";
import {
  getPromptDraftAccessor,
  usePromptDraftStorage,
} from "@/hooks/usePromptDraftStorage";
import { useRouteState } from "@/hooks/useRouteState";
import { registerPaneComposerFocus } from "@/lib/pane-composer-focus";
import { createBbDesktopApi } from "@/test/bb-desktop-test-utils";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  PluginComposerHostScopeProvider,
  usePluginComposerHost,
  usePublishPluginComposerHost,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { PluginContext } from "@/components/plugin/plugin-context";
import { useComposer } from "@/lib/plugin-sdk-hooks";
import {
  PaneContext,
  usePaneSecondaryPanelRegistration,
  type PaneContextValue,
} from "./PaneContext";
import {
  RouteNavigationProvider,
  useImmediateRouteNavigate,
} from "@/components/ui/app-route-anchor";
import {
  getPluginPageSecondaryPanelWidthPercentAtom,
  secondaryPanelWidthPercentAtom,
} from "@/components/secondary-panel/threadSecondaryPanelAtoms";
import { SplitThreadArea } from "./SplitThreadArea";
import { applyThreadOpenToLayout } from "./splitThreadNavigation";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { LocationProbe } from "@/test/location-probe";

const threadStore = vi.hoisted(
  () =>
    new Map<string, { archivedAt: number | null; deletedAt: number | null }>(),
);
const viewportState = vi.hoisted(() => ({
  compact: false,
  listeners: new Set<() => void>(),
}));
const paneMounts = vi.hoisted(() => new Map<string, number>());
const sidebarState = vi.hoisted(() => ({ showing: true }));
const panelFullScreenState = vi.hoisted(() => ({
  isMainCollapsed: false,
}));
const panelGroupLayoutState = vi.hoisted(() => ({ layout: [100, 0] }));
const commandHandlers = vi.hoisted(() => new Map<string, () => boolean>());
const paneContextRenders = vi.hoisted(
  () => new Map<string, Array<PaneContextValue | null>>(),
);
const timelineProbe = vi.hoisted(() => ({
  active: false,
  calls: new Map<string, number>(),
}));

const composerScopeProbe = vi.hoisted(() => ({ active: false }));
const routeCommits = vi.hoisted(
  (): Array<{ path: string; panes: string[] }> => [],
);

function ThreadComposerScope({
  projectId,
  threadId,
}: {
  projectId: string;
  threadId: string;
}) {
  return (
    <PluginComposerHostScopeProvider>
      <ThreadComposerHostPublisher projectId={projectId} threadId={threadId} />
      <PluginContext.Provider value="composer-scope-probe">
        <PluginComposerScopeConsumer />
      </PluginContext.Provider>
    </PluginComposerHostScopeProvider>
  );
}

function ThreadComposerHostPublisher({
  projectId,
  threadId,
}: {
  projectId: string;
  threadId: string;
}) {
  const promptDraft = usePromptDraftStorage({
    kind: "thread",
    projectId,
    threadId,
  });
  const host = useMemo<PluginComposerHost>(
    () => ({
      scope: {
        kind: "thread",
        threadId,
        projectId: "proj_test",
        environmentId: null,
      },
      textEffectKey: promptDraft.storageKey,
      getCurrent: promptDraft.getCurrent,
      subscribeDraft: promptDraft.subscribe,
      setDraft: promptDraft.setDraft,
      focus: () => undefined,
    }),
    [
      promptDraft.getCurrent,
      promptDraft.setDraft,
      promptDraft.storageKey,
      promptDraft.subscribe,
      threadId,
    ],
  );
  usePublishPluginComposerHost(host);
  return null;
}

function PluginComposerScopeConsumer() {
  const composer = useComposer();
  const scopeThreadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : "none";
  return (
    <div
      data-testid="plugin-composer"
      data-scope-thread={scopeThreadId}
      data-key={composer.key}
    >
      <span data-testid="plugin-composer-text">{composer.text}</span>
      <button
        type="button"
        data-testid="plugin-composer-replace"
        onClick={() =>
          composer.replace({
            text: `plugin edit for ${scopeThreadId}`,
            mentions: [],
          })
        }
      />
    </div>
  );
}

function HostedComposerScopeProbe({ threadId }: { threadId: string }) {
  const composerHost = usePluginComposerHost();
  return (
    <div data-testid={`hosted-composer-scope-${threadId}`}>
      {composerHost?.scope.kind === "thread"
        ? composerHost.scope.threadId
        : "missing"}
    </div>
  );
}

function RootComposeFixture() {
  const pane = useContext(PaneContext);
  paneContextRenders.set("new-thread", [
    ...(paneContextRenders.get("new-thread") ?? []),
    pane,
  ]);
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const panelModel = useMemo(
    () => ({
      composerHost: null,
      contentKey: "new-thread",
      isMainCollapsed: false,
      isOpen: isPanelOpen,
      panel: <div data-testid="hosted-new-thread-panel" />,
      onToggle: () => setIsPanelOpen((open) => !open),
      transitionsReady: true,
      widthPercentAtom: secondaryPanelWidthPercentAtom,
    }),
    [isPanelOpen],
  );
  usePaneSecondaryPanelRegistration(
    pane?.secondaryPanelHost ?? null,
    panelModel,
  );
  useEffect(() => {
    paneMounts.set("new-thread", (paneMounts.get("new-thread") ?? 0) + 1);
  }, []);
  return (
    <div data-testid="root-compose-view">
      <textarea data-testid="draft-new-thread" />
    </div>
  );
}

vi.mock("@bb/shared-ui/hooks/use-compact-viewport", async () => {
  const React = await import("react");
  const subscribe = (listener: () => void) => {
    viewportState.listeners.add(listener);
    return () => {
      viewportState.listeners.delete(listener);
    };
  };
  const getSnapshot = () => viewportState.compact;
  return {
    useIsCompactViewport: () =>
      React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot),
  };
});

function setCompactViewport(compact: boolean) {
  act(() => {
    viewportState.compact = compact;
    viewportState.listeners.forEach((listener) => listener());
  });
}

vi.mock("@/hooks/queries/thread-queries", () => ({
  startThreadOpenReads: () => {},
  useThread: (id: string) => {
    const entry = threadStore.get(id);
    if (entry === undefined) {
      return { data: undefined, isSuccess: false, isError: false, error: null };
    }
    return {
      data: { id, archivedAt: entry.archivedAt, deletedAt: entry.deletedAt },
      isSuccess: true,
      isError: false,
      error: null,
    };
  },
}));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandContext: () => undefined,
  useAppCommandHandler: (command: string, handler: () => boolean) => {
    commandHandlers.set(command, handler);
  },
  useAppCommandShortcut: () => null,
  useIsAppCommandModifierHeld: () => false,
  useIndexedAppCommandHandlers: (
    commands: readonly string[],
    handler: (index: number) => boolean,
  ) => {
    commands.forEach((command, index) =>
      commandHandlers.set(command, () => handler(index)),
    );
  },
}));

vi.mock("react-resizable-panels", async () => {
  const React = await import("react");
  const PanelGroup = React.forwardRef<
    {
      getLayout: () => number[];
      setLayout: (layout: number[]) => void;
    },
    React.HTMLAttributes<HTMLDivElement> & { children?: ReactNode }
  >(({ children, ...props }, ref) => {
    React.useImperativeHandle(
      ref,
      () => ({
        getLayout: () => panelGroupLayoutState.layout,
        setLayout: (layout: number[]) => {
          panelGroupLayoutState.layout = layout;
        },
      }),
      [],
    );
    return (
      <div {...props} data-testid="workspace-panel-group">
        {children}
      </div>
    );
  });
  PanelGroup.displayName = "MockPanelGroup";
  const Panel = ({ children, id }: { children?: ReactNode; id?: string }) => (
    <div data-testid="workspace-panel" data-panel-id={id}>
      {children}
    </div>
  );
  const PanelResizeHandle = ({
    children,
    className,
    id,
  }: {
    children?: ReactNode;
    className?: string;
    id?: string;
  }) => (
    <div
      id={id}
      className={className}
      data-testid="workspace-panel-resize-handle"
    >
      {children}
    </div>
  );
  return { Panel, PanelGroup, PanelResizeHandle };
});

vi.mock("@/components/ui/sidebar.js", () => ({
  useIsSidebarShowing: () => sidebarState.showing,
  useOptionalIsSidebarShowing: () => sidebarState.showing,
  useSidebarKeepsCollapsedRail: () => false,
  useIsSidebarFramed: () => false,
}));

vi.mock("@/views/RootComposeView", () => ({
  RootComposeView: RootComposeFixture,
}));

vi.mock("@/components/plugin/PluginPanelRightPanelHost", () => ({
  PluginPanelRightPanelHost: ({
    children,
    flushPageInsets,
    panelPath,
    pluginId,
  }: {
    children: ReactNode;
    flushPageInsets?: boolean;
    panelPath: string;
    pluginId: string;
  }) => {
    const pane = useContext(PaneContext);
    const [isPanelOpen, setIsPanelOpen] = useState(false);
    const [isDetailTabOpen, setIsDetailTabOpen] = useState(false);
    const panelModel = useMemo(
      () => ({
        composerHost: null,
        contentKey: `plugin-panel:${pluginId}:${panelPath}`,
        isMainCollapsed: false,
        isOpen: isPanelOpen,
        panel: (
          <div data-testid="hosted-plugin-app-panel">
            <div data-testid="workspace-panel-resize-handle" className="z-[30]">
              <span data-panel-resize-hit-target="" />
            </div>
            {isPanelOpen ? (
              <button
                type="button"
                aria-label="Hide right panel"
                onClick={() => setIsPanelOpen(false)}
              />
            ) : null}
          </div>
        ),
        onToggle: () => setIsPanelOpen((open) => !open),
        transitionsReady: true,
        widthPercentAtom: getPluginPageSecondaryPanelWidthPercentAtom({
          panelPath,
          pluginId,
        }),
      }),
      [isPanelOpen, panelPath, pluginId],
    );
    usePaneSecondaryPanelRegistration(
      pane?.secondaryPanelHost ?? null,
      panelModel,
    );
    return (
      <div
        data-testid="plugin-browser-host"
        data-flush-page-insets={String(flushPageInsets === true)}
        data-panel-path={panelPath}
        data-plugin-id={pluginId}
        data-detail-tab-open={String(isDetailTabOpen)}
      >
        {children}
        <button type="button" onClick={() => setIsDetailTabOpen(true)}>
          Open plugin detail tab
        </button>
      </div>
    );
  },
}));

function RoutedThreadPaneFixture() {
  const route = useRouteState();
  return (
    <ThreadPaneFixture
      projectId={route.projectId ?? "proj_personal"}
      threadId={route.threadId ?? "thr-a"}
    />
  );
}

vi.mock("./LazyThreadDetailView", () => ({
  LazyThreadDetailView: (props: {
    surface: "page" | "pane";
    projectId?: string;
    threadId?: string;
    timelineEnabled?: boolean;
  }) =>
    props.surface === "page" ? (
      <RoutedThreadPaneFixture />
    ) : (
      <ThreadPaneFixture
        projectId={props.projectId ?? "proj_personal"}
        threadId={props.threadId ?? "thr-a"}
        timelineEnabled={props.timelineEnabled}
      />
    ),
}));

function ThreadPaneFixture({
  projectId,
  threadId,
  timelineEnabled = true,
}: {
  projectId: string;
  threadId: string;
  timelineEnabled?: boolean;
}) {
  useQuery({
    queryKey: ["timeline-probe", threadId],
    queryFn: () => {
      const next = (timelineProbe.calls.get(threadId) ?? 0) + 1;
      timelineProbe.calls.set(threadId, next);
      return next;
    },
    enabled: timelineProbe.active && timelineEnabled,
  });
  const pane = useContext(PaneContext);
  paneContextRenders.set(threadId, [
    ...(paneContextRenders.get(threadId) ?? []),
    pane,
  ]);
  const [isPanelOpen, setIsPanelOpen] = useState(threadId === "thr-a");
  const composerHost = useMemo<PluginComposerHost>(() => {
    const draft = { attachments: [], mentions: [], text: "" };
    return {
      scope: {
        kind: "thread",
        threadId,
        projectId: "proj_test",
        environmentId: null,
      },
      textEffectKey: `test-draft-${threadId}`,
      getCurrent: () => draft,
      subscribeDraft: () => () => {},
      setDraft: () => undefined,
      focus: () => undefined,
    };
  }, [threadId]);
  const panelModel = useMemo(
    () => ({
      composerHost,
      contentKey: threadId,
      isMainCollapsed: panelFullScreenState.isMainCollapsed,
      isOpen: isPanelOpen,
      panel: (
        <div data-testid={`hosted-panel-${threadId}`}>
          <HostedComposerScopeProbe threadId={threadId} />
        </div>
      ),
      onToggle: () => setIsPanelOpen((open) => !open),
      transitionsReady: true,
      widthPercentAtom: secondaryPanelWidthPercentAtom,
    }),
    [composerHost, isPanelOpen, threadId],
  );
  usePaneSecondaryPanelRegistration(
    pane?.secondaryPanelHost ?? null,
    panelModel,
  );
  const draft = usePromptDraftStorage({
    kind: "thread",
    projectId,
    threadId,
  });
  const composerRootRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    paneMounts.set(threadId, (paneMounts.get(threadId) ?? 0) + 1);
  }, [threadId]);
  useEffect(() => {
    const root = composerRootRef.current;
    if (root === null) return;
    return registerPaneComposerFocus(root, () => {
      const textarea = textareaRef.current;
      if (textarea === null || textarea.disabled) return false;
      textarea.focus();
      return true;
    });
  }, []);
  return (
    <div
      data-testid={`pane-${threadId}`}
      data-focused={pane?.isFocused ? "true" : "false"}
      data-window-top-left-owner={pane?.ownsWindowTopLeft ? "true" : "false"}
    >
      <div
        data-testid={`drag-${threadId}`}
        onPointerDown={(event) => pane?.beginPaneDrag?.(event, threadId)}
      />
      <div ref={composerRootRef}>
        <textarea
          ref={textareaRef}
          data-testid={`draft-${threadId}`}
          value={draft.text}
          onChange={(event) => draft.setTextAndMentions(event.target.value, [])}
        />
      </div>
      <div
        data-testid={`scroll-${threadId}`}
        style={{ height: 20, overflow: "auto" }}
      >
        <div style={{ height: 100 }} />
      </div>
      {composerScopeProbe.active ? (
        <ThreadComposerScope projectId={projectId} threadId={threadId} />
      ) : null}
      {pane?.onRequestClose ? (
        <button
          type="button"
          data-testid={`close-${threadId}`}
          onClick={pane.onRequestClose}
        >
          close
        </button>
      ) : null}
      {pane?.onToggleMaximize ? (
        <button
          type="button"
          data-testid={`maximize-${threadId}`}
          onClick={pane.onToggleMaximize}
        >
          {pane.isMaximized ? "restore" : "maximize"}
        </button>
      ) : null}
      {pane?.onMoveToSide ? (
        <button
          type="button"
          data-testid={`move-right-${threadId}`}
          onClick={() => pane.onMoveToSide?.("right")}
        >
          move right
        </button>
      ) : null}
    </div>
  );
}

const { queryClient } = createQueryClientTestHarness();

function threadContent(threadId: string) {
  return {
    kind: "thread" as const,
    projectId: PERSONAL_PROJECT_ID,
    threadId,
  };
}

function stackingLayer(element: HTMLElement): number {
  for (const token of element.classList) {
    const match = /^z-(?:\[(\d+)\]|(\d+))$/.exec(token);
    if (match !== null) {
      return Number(match[1] ?? match[2]);
    }
  }
  return 0;
}

function twoPaneLayout(
  focusedPaneId: "pane-1" | "pane-2",
  dir: "row" | "col" = "row",
): SplitLayout {
  return {
    root: {
      type: "split",
      dir,
      sizes: [0.5, 0.5],
      children: [
        { type: "pane", paneId: "pane-1", content: threadContent("thr-a") },
        { type: "pane", paneId: "pane-2", content: threadContent("thr-b") },
      ],
    },
    focusedPaneId,
  };
}

function fourPaneThreadLayout(): SplitLayout {
  const row = (
    first: [string, string],
    second: [string, string],
  ): LayoutNode => ({
    type: "split",
    dir: "row",
    sizes: [0.5, 0.5],
    children: [
      { type: "pane", paneId: first[0], content: threadContent(first[1]) },
      { type: "pane", paneId: second[0], content: threadContent(second[1]) },
    ],
  });
  return {
    root: {
      type: "split",
      dir: "col",
      sizes: [0.5, 0.5],
      children: [
        row(["pane-1", "thr-a"], ["pane-2", "thr-b"]),
        row(["pane-3", "thr-c"], ["pane-4", "thr-d"]),
      ],
    },
    focusedPaneId: "pane-1",
  };
}

function eightPaneThreadLayout(): SplitLayout {
  let layout: SplitLayout | null = null;
  for (let index = 0; index < 8; index += 1) {
    layout = applyThreadOpenToLayout(
      layout,
      {
        projectId: PERSONAL_PROJECT_ID,
        threadId: `thr-${String.fromCharCode(97 + index)}`,
      },
      index === 0 ? "replace" : "right",
    );
  }
  if (layout === null) {
    throw new Error("Expected eight-pane layout");
  }
  return layout;
}

const docsContent: PaneContent = {
  kind: "plugin-panel",
  pluginId: "docs",
  panelPath: "docs",
  subPath: "",
};

const pluginGuideContent: PaneContent = {
  kind: "plugin-panel",
  pluginId: "plugin-api-docs",
  panelPath: "plugin-api",
  subPath: "",
};

const newThreadContent: PaneContent = { kind: "new-thread" };

function pluginContent(panelPath: string): PaneContent {
  return {
    kind: "plugin-panel",
    pluginId: "test-plugin",
    panelPath,
    subPath: "",
  };
}

function fourPanePluginLayout(): SplitLayout {
  return {
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            {
              type: "pane",
              paneId: "pane-top-left",
              content: pluginContent("top-left"),
            },
            {
              type: "pane",
              paneId: "pane-bottom-left",
              content: pluginContent("bottom-left"),
            },
          ],
        },
        {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            {
              type: "pane",
              paneId: "pane-top-right",
              content: pluginContent("top-right"),
            },
            {
              type: "pane",
              paneId: "pane-bottom-right",
              content: pluginContent("bottom-right"),
            },
          ],
        },
      ],
    },
    focusedPaneId: "pane-bottom-right",
  };
}

function pluginSplitLayout(): SplitLayout {
  return {
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        { type: "pane", paneId: "pane-1", content: threadContent("thr-a") },
        { type: "pane", paneId: "pane-2", content: docsContent },
      ],
    },
    focusedPaneId: "pane-2",
  };
}

function twoPluginSplitLayout(): SplitLayout {
  return {
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        {
          type: "pane",
          paneId: "pane-automations",
          content: pluginContent("automations"),
        },
        { type: "pane", paneId: "pane-docs", content: docsContent },
      ],
    },
    focusedPaneId: "pane-docs",
  };
}

const createdThread = { projectId: PERSONAL_PROJECT_ID, threadId: "thr-c" };

function composerSplitLayout(): SplitLayout {
  return {
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        { type: "pane", paneId: "pane-1", content: threadContent("thr-a") },
        { type: "pane", paneId: "pane-2", content: newThreadContent },
      ],
    },
    focusedPaneId: "pane-2",
  };
}

function paneContents(layout: SplitLayout | null): PaneContent[] {
  return layout === null
    ? []
    : listPanes(layout.root).map((pane) => pane.content);
}

async function findComposerPane(): Promise<PaneContextValue> {
  await screen.findByTestId("root-compose-view");
  const pane = paneContextRenders.get("new-thread")?.at(-1);
  if (pane === undefined || pane === null) {
    throw new Error("Expected pane context for the new-thread composer");
  }
  return pane;
}

function LeavableWorkspace() {
  const [inWorkspace, setInWorkspace] = useState(true);
  return (
    <>
      {inWorkspace ? <RouteAwareSplitArea /> : null}
      <button
        type="button"
        data-testid="leave-workspace"
        onClick={() => setInWorkspace(false)}
      >
        leave
      </button>
    </>
  );
}

function threadPath(threadId: string): string {
  return `/threads/${threadId}`;
}

function registerDocsPanel() {
  setPluginSlotRegistrations(
    "docs",
    makePluginRegistrationSet({
      navPanels: [
        {
          id: "docs",
          title: "Docs",
          icon: "FileText",
          path: "docs",
          component: () => <div>Docs panel</div>,
        },
      ],
    }),
  );
}

function OpenSplitButton() {
  const store = useStore();
  const navigate = useImmediateRouteNavigate();
  return (
    <button
      onClick={() =>
        openThread({
          navigate,
          projectId: PERSONAL_PROJECT_ID,
          threadId: "thr-c",
          split: { zone: "right", store, isCompact: false },
        })
      }
    >
      Open thr-c
    </button>
  );
}

function ExternalNav({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      data-testid="external-nav"
      onClick={() => void navigate(to)}
    >
      go
    </button>
  );
}

function RouteCommitProbe() {
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    routeCommits.push({
      path: pathname,
      panes: screen
        .queryAllByTestId(/^pane-thr-/)
        .map((pane) => pane.getAttribute("data-testid") ?? ""),
    });
  }, [pathname]);
  return null;
}

function PluginPanelLifecycleHarness() {
  const [routeContent, setRouteContent] =
    useState<PaneContent>(pluginGuideContent);
  return (
    <>
      <SplitThreadArea routeContent={routeContent} />
      <button
        type="button"
        onClick={() =>
          setRouteContent((current) =>
            current.kind === "plugin-panel" && current.subPath === ""
              ? { ...pluginGuideContent, subPath: "the-composer" }
              : docsContent,
          )
        }
      >
        Navigate plugin panel
      </button>
    </>
  );
}

function RouteAwareSplitArea() {
  const location = useLocation();
  return (
    <SplitThreadArea
      routeContent={
        location.pathname === "/"
          ? newThreadContent
          : location.pathname.startsWith("/plugins/")
            ? docsContent
            : undefined
      }
    />
  );
}

function renderSplitArea(options: {
  path: string;
  layout?: SplitLayout;
  externalTo?: string;
  children?: ReactNode;
  routeContent?: PaneContent;
  routeAwareContent?: boolean;
  leavableWorkspace?: boolean;
  pluginPanelLifecycle?: boolean;
  maximizedPaneId?: string;
}) {
  const store = createStore();
  if (options.layout !== undefined) {
    store.set(splitLayoutAtom, options.layout);
  }
  if (options.maximizedPaneId !== undefined) {
    store.set(maximizedPaneIdAtom, options.maximizedPaneId);
  }
  render(
    <TooltipProvider delayDuration={0}>
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[options.path]}>
            <RouteNavigationProvider>
              {options.pluginPanelLifecycle ? (
                <PluginPanelLifecycleHarness />
              ) : options.leavableWorkspace ? (
                <LeavableWorkspace />
              ) : options.routeAwareContent ? (
                <RouteAwareSplitArea />
              ) : (
                <SplitThreadArea routeContent={options.routeContent} />
              )}
              {options.children}
              <LocationProbe />
              <RouteCommitProbe />
              {options.externalTo !== undefined ? (
                <ExternalNav to={options.externalTo} />
              ) : null}
            </RouteNavigationProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>
    </TooltipProvider>,
  );
  return store;
}

beforeEach(() => {
  viewportState.compact = false;
  sidebarState.showing = true;
  panelFullScreenState.isMainCollapsed = false;
  panelGroupLayoutState.layout = [100, 0];
  commandHandlers.clear();
  paneContextRenders.clear();
  paneMounts.clear();
  timelineProbe.active = false;
  timelineProbe.calls.clear();
  composerScopeProbe.active = false;
  routeCommits.length = 0;
  threadStore.set("thr-a", { archivedAt: null, deletedAt: null });
  threadStore.set("thr-b", { archivedAt: null, deletedAt: null });
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  vi.restoreAllMocks();
  threadStore.clear();
  resetPluginSlotStoreForTest();
  delete window.bbDesktop;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("SplitThreadArea", () => {
  it("hosts Browser-tab navigation on compact plugin-panel routes", async () => {
    viewportState.compact = true;

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: pluginSplitLayout(),
      routeContent: docsContent,
    });

    const host = await screen.findByTestId("plugin-browser-host");
    expect(host.dataset.pluginId).toBe("docs");
    expect(host.dataset.panelPath).toBe("docs");
    expect(host.dataset.flushPageInsets).toBe("true");
  });

  it("preserves detail state within the Guide and clears it for another plugin page", async () => {
    renderSplitArea({
      path: "/plugins/plugin-api-docs/plugin-api",
      pluginPanelLifecycle: true,
    });

    const host = await screen.findByTestId("plugin-browser-host");
    fireEvent.click(
      screen.getByRole("button", { name: "Open plugin detail tab" }),
    );
    expect(host.dataset.detailTabOpen).toBe("true");

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate plugin panel" }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("plugin-browser-host").dataset.detailTabOpen,
      ).toBe("true"),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate plugin panel" }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("plugin-browser-host").dataset.detailTabOpen,
      ).toBe("false"),
    );
  });

  it("applies spotlight pane actions to the targeted open split and preference", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });
    store.set(dimInactiveSplitsAtom, false);

    act(() => {
      wsManager.handleIncomingMessage(
        JSON.stringify({
          type: "thread-pane-action",
          projectId: PERSONAL_PROJECT_ID,
          threadId: "thr-a",
          action: "spotlight",
        }),
      );
    });

    await waitFor(() => {
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
      expect(store.get(dimInactiveSplitsAtom)).toBe(true);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });

    act(() => {
      wsManager.handleIncomingMessage(
        JSON.stringify({
          type: "thread-pane-action",
          projectId: PERSONAL_PROJECT_ID,
          threadId: "thr-b",
          action: "clear-spotlight",
        }),
      );
    });

    await waitFor(() => {
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
      expect(store.get(dimInactiveSplitsAtom)).toBe(false);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(window.localStorage.getItem(DIM_INACTIVE_SPLITS_STORAGE_KEY)).toBe(
      "false",
    );
  });

  it("maximizes without changing the split tree and restores mounted pane state", async () => {
    const initialLayout = twoPaneLayout("pane-1");
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: initialLayout,
    });
    fireEvent.change(await screen.findByTestId("draft-thr-b"), {
      target: { value: "preserve this hidden draft" },
    });

    fireEvent.click(screen.getByTestId("maximize-thr-a"));

    const paneA = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-1"]',
    );
    const paneB = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-2"]',
    );
    expect(paneA?.getAttribute("data-maximized")).toBe("true");
    expect(paneA?.className).toContain("absolute");
    expect(paneB?.className).toContain("invisible");
    expect(paneB?.getAttribute("aria-hidden")).toBe("true");
    expect(paneB?.style.contentVisibility).toBe("hidden");
    expect(screen.getByTestId("draft-thr-b")).toBeTruthy();
    expect(store.get(splitLayoutAtom)?.root).toEqual(initialLayout.root);
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");

    fireEvent.click(screen.getByTestId("maximize-thr-a"));

    expect(paneA?.getAttribute("data-maximized")).toBeNull();
    expect(paneB?.className).not.toContain("invisible");
    expect(paneB?.style.contentVisibility).toBe("");
    expect(
      (screen.getByTestId("draft-thr-b") as HTMLTextAreaElement).value,
    ).toBe("preserve this hidden draft");
    expect(store.get(splitLayoutAtom)?.root).toEqual(initialLayout.root);
    expect(store.get(maximizedPaneIdAtom)).toBeNull();
    fireEvent.change(screen.getByTestId("draft-thr-b"), {
      target: { value: "" },
    });
  });

  it("pauses a hidden pane timeline and refreshes it when restored", async () => {
    timelineProbe.active = true;
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    await waitFor(() => {
      expect(timelineProbe.calls.get("thr-a")).toBe(1);
      expect(timelineProbe.calls.get("thr-b")).toBe(1);
    });

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["timeline-probe", "thr-b"],
      });
    });
    expect(timelineProbe.calls.get("thr-b")).toBe(1);

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await waitFor(() => expect(timelineProbe.calls.get("thr-b")).toBe(2));
  });

  it("temporarily replaces panel full screen with a clean thread full screen", async () => {
    panelFullScreenState.isMainCollapsed = true;
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    expect(screen.queryByTestId("mock-collapsed-thread-rail")).toBeNull();
    fireEvent.click(await screen.findByTestId("maximize-thr-a"));

    expect(screen.getByTestId("maximize-thr-a").textContent).toBe("restore");
    await waitFor(() => {
      expect(panelGroupLayoutState.layout).toEqual([100, 0]);
    });

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    expect(screen.queryByTestId("mock-collapsed-thread-rail")).toBeNull();
    await waitFor(() => {
      expect(panelGroupLayoutState.layout).toEqual([0, 100]);
    });
  });

  it("preserves a hidden pane's mounted scroll position through restore", async () => {
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const hiddenScroller = screen.getByTestId("scroll-thr-b");
    hiddenScroller.scrollTop = 12;
    fireEvent.scroll(hiddenScroller);

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    const hiddenPane = screen
      .getByTestId("pane-thr-b")
      .closest("[data-split-pane-id]");
    await waitFor(() =>
      expect(hiddenPane?.getAttribute("aria-hidden")).toBe("true"),
    );

    hiddenScroller.scrollTop = 0;
    fireEvent.scroll(hiddenScroller);
    fireEvent.click(screen.getByTestId("maximize-thr-a"));

    await waitFor(() => expect(hiddenScroller.scrollTop).toBe(12));
    expect(hiddenPane?.getAttribute("aria-hidden")).toBeNull();

    hiddenScroller.scrollTop = 0;
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await waitFor(() => expect(hiddenScroller.scrollTop).toBe(0));
  });

  it("stops the restore loop once positions settle instead of burning 30 frames", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = ++frameId;
      frames.set(id, callback);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    const flushFrames = () => {
      for (let round = 0; frames.size > 0 && round < 30; round += 1) {
        const callbacks = [...frames.values()];
        frames.clear();
        act(() => {
          for (const callback of callbacks) callback(performance.now());
        });
      }
      expect(frames.size).toBe(0);
    };
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const hiddenScroller = await screen.findByTestId("scroll-thr-b");
    hiddenScroller.scrollTop = 12;
    fireEvent.scroll(hiddenScroller);

    let scrollTopValue = 12;
    const writes: number[] = [];
    Object.defineProperty(hiddenScroller, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value: number) => {
        writes.push(value);
        scrollTopValue = value;
      },
    });

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    flushFrames();
    expect(writes).toHaveLength(0);

    Object.defineProperty(hiddenScroller, "scrollTop", {
      configurable: true,
      get: () => 0,
      set: (value: number) => {
        writes.push(value);
      },
    });
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    flushFrames();
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.length).toBeLessThanOrEqual(6);
  });

  it("toggles the focused pane through the discoverable app command", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });
    await screen.findByTestId("pane-thr-b");

    expect(commandHandlers.get("pane.maximize.toggle")?.()).toBe(true);
    await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBe("pane-2"));
    expect(commandHandlers.get("pane.maximize.toggle")?.()).toBe(true);
    await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBeNull());
  });

  it("moves vertically between stacked chats and preserves focus at an edge", async () => {
    const layout = twoPaneLayout("pane-1");
    if (layout.root.type !== "split") throw new Error("Expected split fixture");
    layout.root.dir = "col";
    const store = renderSplitArea({ path: threadPath("thr-a"), layout });
    await screen.findByTestId("pane-thr-a");
    expect(commandHandlers.get("pane.focus.right")?.()).toBe(false);
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    act(() => {
      expect(commandHandlers.get("pane.focus.down")?.()).toBe(true);
    });
    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2"),
    );
    expect(commandHandlers.get("pane.focus.down")?.()).toBe(false);
    act(() => {
      expect(commandHandlers.get("pane.focus.up")?.()).toBe(true);
    });
    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1"),
    );
  });

  it("routes arrangement actions through the existing split move operation", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    fireEvent.click(await screen.findByTestId("move-right-thr-a"));

    expect(
      listPanes(
        store.get(splitLayoutAtom)?.root ?? twoPaneLayout("pane-1").root,
      ).map((pane) => pane.paneId),
    ).toEqual(["pane-2", "pane-1"]);
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
  });

  it("carries maximization through focus, CLI-style open, and pane move", async () => {
    const store = renderSplitArea({
      children: <OpenSplitButton />,
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
      maximizedPaneId: "pane-1",
    });
    await screen.findByTestId("pane-thr-a");

    expect(commandHandlers.get("pane.focus.right")?.()).toBe(true);
    await waitFor(() => {
      expect(store.get(maximizedPaneIdAtom)).toBe("pane-2");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Open thr-c" }));
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-c"),
      );
      expect(store.get(maximizedPaneIdAtom)).toBe("pane-3");
    });
    const opened = store.get(splitLayoutAtom);
    if (!opened) throw new Error("Expected an open split layout");

    act(() => {
      store.set(splitLayoutAtom, movePane(opened, "pane-3", "pane-1", "left"));
    });
    await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBe("pane-3"));
    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(3);
  });

  it("reveals move targets during a maximized drag and restores after drop", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
      maximizedPaneId: "pane-1",
    });
    await screen.findByTestId("pane-thr-a");
    const paneA = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-1"]',
    );
    const paneB = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-2"]',
    );
    if (paneA === null || paneB === null)
      throw new Error("Missing split panes");
    const originalElementsFromPoint = document.elementsFromPoint;
    document.elementsFromPoint = vi.fn((x: number) =>
      x >= 500 ? [paneB] : [paneA],
    ) as typeof document.elementsFromPoint;
    Object.defineProperty(paneA, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 0,
        right: 500,
        top: 0,
        bottom: 800,
        width: 500,
        height: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(paneB, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 500,
        right: 1000,
        top: 0,
        bottom: 800,
        width: 500,
        height: 800,
        x: 500,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    try {
      fireEvent.pointerDown(screen.getByTestId("drag-thr-a"), {
        button: 0,
        clientX: 100,
        clientY: 100,
      });
      fireEvent.pointerMove(window, { clientX: 130, clientY: 100 });
      await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBeNull());
      expect(paneB.className).not.toContain("invisible");

      fireEvent.pointerMove(window, { clientX: 750, clientY: 400 });
      fireEvent.pointerUp(window, { clientX: 750, clientY: 400 });
      fireEvent.click(window);

      await waitFor(() =>
        expect(store.get(maximizedPaneIdAtom)).toBe("pane-2"),
      );
      expect(store.get(splitLayoutAtom)?.root).toMatchObject({
        type: "split",
        children: [
          {
            type: "pane",
            paneId: "pane-1",
            content: { kind: "thread", threadId: "thr-b" },
          },
          {
            type: "pane",
            paneId: "pane-2",
            content: { kind: "thread", threadId: "thr-a" },
          },
        ],
      });
      expect(paneA.className).toContain("invisible");
      expect(paneB.getAttribute("data-maximized")).toBe("true");
    } finally {
      document.elementsFromPoint = originalElementsFromPoint;
    }
  });

  it("restores maximization when an engaged pane drag is cancelled", async () => {
    const initialLayout = twoPaneLayout("pane-1");
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: initialLayout,
      maximizedPaneId: "pane-1",
    });
    await screen.findByTestId("pane-thr-a");

    const originalElementsFromPoint = document.elementsFromPoint;
    document.elementsFromPoint = vi.fn(
      () => [],
    ) as typeof document.elementsFromPoint;
    try {
      fireEvent.pointerDown(screen.getByTestId("drag-thr-a"), {
        button: 0,
        clientX: 100,
        clientY: 100,
      });
      fireEvent.pointerMove(window, { clientX: 130, clientY: 100 });
      await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBeNull());
      fireEvent.pointerCancel(window, { clientX: 130, clientY: 100 });
      fireEvent.click(window);

      await waitFor(() =>
        expect(store.get(maximizedPaneIdAtom)).toBe("pane-1"),
      );
      expect(store.get(splitLayoutAtom)?.root).toEqual(initialLayout.root);
    } finally {
      document.elementsFromPoint = originalElementsFromPoint;
    }
  });

  it("restores survivors when the maximized pane closes", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      maximizedPaneId: "pane-2",
    });
    await screen.findByTestId("pane-thr-b");

    fireEvent.click(screen.getByTestId("close-thr-b"));

    await waitFor(() => expect(screen.queryByTestId("pane-thr-b")).toBeNull());
    expect(store.get(maximizedPaneIdAtom)).toBeNull();
    expect(document.querySelector('[data-split-pane-id="pane-1"]')).toBeNull();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
  });

  it("suppresses split maximization on compact viewports without discarding it", async () => {
    viewportState.compact = true;
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
      maximizedPaneId: "pane-1",
    });

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    expect(screen.queryByTestId("maximize-thr-a")).toBeNull();
    expect(store.get(splitLayoutAtom)?.root.type).toBe("split");
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");
  });

  it("keeps the divider above pane headers so stacked splits stay resizable", () => {
    renderSplitArea({
      path: "/",
      layout: {
        root: {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            { type: "pane", paneId: "pane-1", content: threadContent("thr-a") },
            { type: "pane", paneId: "pane-2", content: newThreadContent },
          ],
        },
        focusedPaneId: "pane-2",
      },
      routeContent: newThreadContent,
    });

    const separator = screen.getByRole("separator");
    const dividerLayer = stackingLayer(separator);
    const lowerHeader = document
      .querySelector<HTMLElement>('[data-split-pane-id="pane-2"]')
      ?.querySelector("header");
    const scrim = document.querySelector<HTMLElement>(
      "[data-pane-focus-scrim]",
    );
    expect(lowerHeader).toBeInstanceOf(HTMLElement);
    expect(scrim).toBeInstanceOf(HTMLElement);
    if (lowerHeader === null || lowerHeader === undefined || scrim === null) {
      return;
    }
    expect(stackingLayer(lowerHeader)).toBeLessThan(dividerLayer);
    expect(stackingLayer(scrim)).toBeLessThan(dividerLayer);
  });

  it("keeps drag updates local and persists the resized pair once on release", () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const separator = screen.getByRole("separator");
    const previous = separator.previousElementSibling;
    const next = separator.nextElementSibling;
    if (!(previous instanceof HTMLElement) || !(next instanceof HTMLElement)) {
      throw new Error("Expected adjacent split flex items");
    }

    const hitTarget = separator.querySelector<HTMLElement>(
      "[data-split-divider-hit-target]",
    );
    if (hitTarget === null) {
      throw new Error("Expected split divider hit target");
    }
    Object.defineProperty(hitTarget, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(previous, "getBoundingClientRect").mockReturnValue({
      bottom: 300,
      height: 300,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue({
      bottom: 300,
      height: 300,
      left: 406,
      right: 806,
      top: 0,
      width: 400,
      x: 406,
      y: 0,
      toJSON: () => ({}),
    });

    const scrollViewport = document.createElement("div");
    scrollViewport.style.overflowY = "auto";
    Object.defineProperties(scrollViewport, {
      clientHeight: { configurable: true, value: 300 },
      scrollHeight: { configurable: true, value: 1_000 },
    });
    vi.spyOn(scrollViewport, "getBoundingClientRect").mockReturnValue({
      bottom: 300,
      height: 300,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const offscreenRow = document.createElement("div");
    offscreenRow.dataset.timelineRowId = "offscreen-row";
    vi.spyOn(offscreenRow, "getBoundingClientRect").mockReturnValue({
      bottom: -450,
      height: 50,
      left: 0,
      right: 400,
      top: -500,
      width: 400,
      x: 0,
      y: -500,
      toJSON: () => ({}),
    });
    scrollViewport.appendChild(offscreenRow);
    previous.appendChild(scrollViewport);

    const splitSizes = () => {
      const root = store.get(splitLayoutAtom)?.root;
      if (root?.type !== "split") {
        throw new Error("Expected split layout");
      }
      return root.sizes;
    };

    fireEvent.pointerDown(hitTarget, { clientX: 403, pointerId: 1 });
    fireEvent.pointerMove(hitTarget, { clientX: 564.2, pointerId: 1 });

    expect(splitSizes()).toEqual([0.5, 0.5]);
    expect(offscreenRow.style.contentVisibility).toBe("hidden");
    expect(offscreenRow.style.containIntrinsicBlockSize).toBe("50px");
    expect(Number.parseFloat(previous.style.flexGrow)).toBeCloseTo(0.7, 5);
    expect(Number.parseFloat(next.style.flexGrow)).toBeCloseTo(0.3, 5);

    fireEvent.pointerUp(hitTarget, { clientX: 564.2, pointerId: 1 });

    expect(splitSizes()[0]).toBeCloseTo(0.7, 5);
    expect(splitSizes()[1]).toBeCloseTo(0.3, 5);
    expect(offscreenRow.style.contentVisibility).toBe("");
    expect(offscreenRow.style.containIntrinsicBlockSize).toBe("");
  });

  it("snaps a workspace divider to its equal two-pane boundary and clears its guide", () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const separator = screen.getByRole("separator");
    const previous = separator.previousElementSibling;
    const next = separator.nextElementSibling;
    const hitTarget = separator.querySelector<HTMLElement>(
      "[data-split-divider-hit-target]",
    );
    if (
      hitTarget === null ||
      !(previous instanceof HTMLElement) ||
      !(next instanceof HTMLElement)
    ) {
      throw new Error("Expected adjacent workspace split items");
    }
    const grid = separator.parentElement;
    if (grid === null) throw new Error("Expected a workspace split grid");
    expect(separator.dataset.splitResizeGridBoundary).toBe("1");
    expect(separator.dataset.splitResizeGridCount).toBe("2");
    Object.defineProperties(hitTarget, {
      releasePointerCapture: { configurable: true, value: vi.fn() },
      setPointerCapture: { configurable: true, value: vi.fn() },
    });
    vi.spyOn(previous, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 300,
      right: 500,
      top: 0,
      width: 200,
      x: 300,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 501,
      right: 900,
      top: 0,
      width: 399,
      x: 501,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(separator, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 500,
      right: 501,
      top: 0,
      width: 1,
      x: 500,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(grid, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 100,
      right: 900,
      top: 0,
      width: 800,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(hitTarget, { clientX: 470, pointerId: 31 });
    fireEvent.pointerMove(hitTarget, { clientX: 518, pointerId: 31 });

    expect(Number.parseFloat(previous.style.flexGrow)).toBeCloseTo(
      199.5 / 599,
      5,
    );
    expect(
      document.querySelector<HTMLElement>("[data-split-resize-snap-guide]")
        ?.style.left,
    ).toBe("500px");

    fireEvent.pointerUp(hitTarget, { clientX: 518, pointerId: 31 });

    const root = store.get(splitLayoutAtom)?.root;
    expect(root?.type).toBe("split");
    if (root?.type === "split") {
      expect(root.sizes[0]).toBeCloseTo(199.5 / 599, 5);
      expect(root.sizes[1]).toBeCloseTo(399.5 / 599, 5);
    }
    expect(document.querySelector("[data-split-resize-snap-guide]")).toBeNull();
  });

  it("keeps workspace separators out of the tab order", () => {
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const separator = screen.getByRole("separator");
    fireEvent.keyDown(separator, { key: "ArrowRight" });

    expect(separator.tabIndex).toBe(-1);
    expect(document.querySelector("[data-split-resize-snap-guide]")).toBeNull();
  });

  it("gives a top-to-bottom split a full-width drag target without thickening its seam", () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1", "col"),
    });
    const separator = screen.getByRole("separator");
    expect(separator.getAttribute("aria-orientation")).toBe("horizontal");

    const hitTarget = separator.querySelector<HTMLElement>(
      "[data-split-divider-hit-target]",
    );
    const previous = separator.previousElementSibling;
    const next = separator.nextElementSibling;
    if (
      hitTarget === null ||
      !(previous instanceof HTMLElement) ||
      !(next instanceof HTMLElement)
    ) {
      throw new Error("Expected a divider hit target between split panes");
    }

    Object.defineProperty(hitTarget, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(previous, "getBoundingClientRect").mockReturnValue({
      bottom: 300,
      height: 300,
      left: 0,
      right: 800,
      top: 0,
      width: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue({
      bottom: 606,
      height: 300,
      left: 0,
      right: 800,
      top: 306,
      width: 800,
      x: 0,
      y: 306,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(hitTarget, { clientY: 303, pointerId: 1 });
    fireEvent.pointerMove(hitTarget, { clientY: 424.2, pointerId: 1 });

    expect(Number.parseFloat(previous.style.flexGrow)).toBeCloseTo(0.7, 5);
    expect(Number.parseFloat(next.style.flexGrow)).toBeCloseTo(0.3, 5);
    expect(store.get(splitLayoutAtom)?.root).toMatchObject({
      dir: "col",
      sizes: [0.5, 0.5],
    });

    fireEvent.pointerUp(hitTarget, { clientY: 424.2, pointerId: 1 });

    const resizedRoot = store.get(splitLayoutAtom)?.root;
    expect(resizedRoot).toMatchObject({ dir: "col" });
    if (resizedRoot?.type !== "split") {
      throw new Error("Expected resized split layout");
    }
    expect(resizedRoot.sizes[0]).toBeCloseTo(0.7, 5);
    expect(resizedRoot.sizes[1]).toBeCloseTo(0.3, 5);
  });

  it("hosts one panel whose visibility survives focus changes between panes", async () => {
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const toggle = await screen.findByTestId("split-workspace-panel-toggle");
    expect(
      toggle.parentElement?.style.getPropertyValue("--panel-collapse-duration"),
    ).toBe("");
    expect(
      screen
        .getByTestId("workspace-panel-group")
        .style.getPropertyValue("--panel-collapse-duration"),
    ).toBe("");
    expect(
      screen.getByTestId("workspace-panel-group").dataset.splitResizeGridRoot,
    ).toBe("");
    expect(
      screen.queryAllByTestId("split-workspace-panel-toggle"),
    ).toHaveLength(1);
    expect(screen.getByTestId("hosted-panel-thr-a")).toBeTruthy();
    expect(screen.getByTestId("hosted-composer-scope-thr-a").textContent).toBe(
      "thr-a",
    );
    expect(screen.queryByTestId("hosted-panel-thr-b")).toBeNull();
    expect(toggle.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(toggle.classList).toContain("hidden");
    expect(toggle.querySelector("button")?.hasAttribute("aria-pressed")).toBe(
      false,
    );

    fireEvent.pointerDown(screen.getByTestId("pane-thr-b"));
    await screen.findByTestId("hosted-panel-thr-b");
    expect(screen.getByTestId("hosted-composer-scope-thr-b").textContent).toBe(
      "thr-b",
    );
    expect(screen.queryByTestId("hosted-panel-thr-a")).toBeNull();
    expect(
      screen
        .getByTestId("split-workspace-panel-toggle")
        .querySelector("button")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Hide right panel" }));
    expect(
      screen
        .getByTestId("split-workspace-panel-toggle")
        .querySelector("button")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(toggle.classList).not.toContain("hidden");

    fireEvent.pointerDown(screen.getByTestId("pane-thr-a"));
    await screen.findByTestId("hosted-panel-thr-a");
    expect(
      screen
        .getByTestId("split-workspace-panel-toggle")
        .querySelector("button")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("keeps the panel available for a focused new-thread pane", async () => {
    renderSplitArea({
      path: "/",
      layout: {
        root: {
          type: "split",
          dir: "row",
          sizes: [0.5, 0.5],
          children: [
            { type: "pane", paneId: "pane-1", content: threadContent("thr-a") },
            { type: "pane", paneId: "pane-2", content: newThreadContent },
          ],
        },
        focusedPaneId: "pane-2",
      },
      routeContent: newThreadContent,
    });

    const showPanel = await screen.findByRole("button", {
      name: "Show right panel",
    });
    expect(showPanel.hasAttribute("disabled")).toBe(false);
    fireEvent.click(showPanel);

    expect(await screen.findByTestId("hosted-new-thread-panel")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Hide right panel" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("hosts the app panel while a plugin pane is focused", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-1";
    renderSplitArea({
      path: threadPath("thr-a"),
      layout,
      routeAwareContent: true,
    });

    const toggle = await screen.findByTestId("split-workspace-panel-toggle");
    await waitFor(() =>
      expect(
        toggle.querySelector("button")?.getAttribute("aria-expanded"),
      ).toBe("true"),
    );
    expect(
      screen.queryByTestId("split-workspace-empty-panel-state"),
    ).toBeNull();
    const pluginPane = document.querySelector('[data-split-pane-id="pane-2"]');
    if (!(pluginPane instanceof HTMLElement)) {
      throw new Error("Expected plugin split pane");
    }

    fireEvent.pointerDown(pluginPane);
    expect(await screen.findByTestId("hosted-plugin-app-panel")).toBeTruthy();
    expect(
      screen.queryByTestId("split-workspace-empty-panel-state"),
    ).toBeNull();
    const panelResizeHandle = screen.getByTestId(
      "workspace-panel-resize-handle",
    );
    expect(
      panelResizeHandle.querySelector("[data-panel-resize-hit-target]"),
    ).not.toBeNull();
    const pluginToggle = screen
      .getByTestId("split-workspace-panel-toggle")
      .querySelector("button");
    expect(pluginToggle?.hasAttribute("disabled")).toBe(false);
    expect(
      pluginPane.querySelector('button[aria-label*="Maximize pane"]'),
    ).not.toBeNull();

    fireEvent.click(pluginToggle!);
    await waitFor(() =>
      expect(
        screen
          .getByTestId("split-workspace-panel-toggle")
          .querySelector("button")
          ?.getAttribute("aria-expanded"),
      ).toBe("false"),
    );

    fireEvent.pointerDown(screen.getByTestId("pane-thr-a"));
    expect(screen.getByTestId("hosted-panel-thr-a")).toBeTruthy();
    expect(
      screen.queryByTestId("split-workspace-empty-panel-state"),
    ).toBeNull();
  });

  it("keeps the right-panel resize target above a bounded pane header", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-1";
    renderSplitArea({
      path: threadPath("thr-a"),
      layout,
      routeAwareContent: true,
    });

    const pluginPane = document.querySelector('[data-split-pane-id="pane-2"]');
    if (!(pluginPane instanceof HTMLElement)) {
      throw new Error("Expected plugin split pane");
    }

    fireEvent.pointerDown(pluginPane);
    await screen.findByTestId("hosted-plugin-app-panel");

    const panelResizeHandle = screen.getByTestId(
      "workspace-panel-resize-handle",
    );
    const pluginPaneHeader = pluginPane.querySelector("header");
    expect(pluginPaneHeader).toBeInstanceOf(HTMLElement);
    if (pluginPaneHeader instanceof HTMLElement) {
      expect(stackingLayer(pluginPaneHeader)).toBeLessThan(
        stackingLayer(panelResizeHandle),
      );
    }
  });

  it("keeps a thread's open panel after focusing a plugin page", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-2";
    renderSplitArea({
      path: "/plugins/docs/docs",
      layout,
      routeAwareContent: true,
    });

    await screen.findByTestId("hosted-plugin-app-panel");
    fireEvent.click(screen.getByRole("button", { name: "Show right panel" }));
    await within(screen.getByTestId("hosted-plugin-app-panel")).findByRole(
      "button",
      { name: "Hide right panel" },
    );

    fireEvent.pointerDown(screen.getByTestId("pane-thr-a"));
    expect(await screen.findByTestId("hosted-panel-thr-a")).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByTestId("hosted-plugin-app-panel")).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Hide right panel" }),
    ).toBeTruthy();
  });

  it("drops the corner reserve while the hosted plugin panel holds the toggle", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-2";
    renderSplitArea({
      path: "/plugins/docs/docs",
      layout,
      routeAwareContent: true,
    });

    await screen.findByTestId("hosted-plugin-app-panel");
    const close = screen.getByRole("button", { name: "Close pane" });
    expect(close.nextElementSibling?.tagName).toBe("SPAN");

    fireEvent.click(screen.getByRole("button", { name: "Show right panel" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Close pane" }).nextElementSibling,
      ).toBeNull(),
    );
    expect(
      screen.getByTestId("split-workspace-panel-toggle").classList,
    ).toContain("hidden");
    expect(
      within(screen.getByTestId("hosted-plugin-app-panel")).getByRole(
        "button",
        { name: "Hide right panel" },
      ),
    ).toBeTruthy();
  });

  it("renders each panel's own query and restores it when focused", async () => {
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: ["browse", "listing"].map((path) => ({
          id: path,
          path,
          title: path,
          icon: "FileText",
          component: ({ experimental_search }) => (
            <button>
              {path}
              {experimental_search}
            </button>
          ),
        })),
      }),
    );
    const browse = {
      kind: "plugin-panel",
      pluginId: "test-plugin",
      panelPath: "browse",
      subPath: "",
      search: "?q=one",
    } as const;
    const listing = { ...browse, panelPath: "listing", search: "?source=two" };
    renderSplitArea({
      path: "/plugins/test-plugin/listing?source=two",
      layout: {
        root: {
          type: "split",
          dir: "row",
          sizes: [0.5, 0.5],
          children: [
            { type: "pane", paneId: "pane-1", content: browse },
            { type: "pane", paneId: "pane-2", content: listing },
          ],
        },
        focusedPaneId: "pane-2",
      },
      routeContent: listing,
    });
    expect(
      await screen.findByRole("button", { name: "listing?source=two" }),
    ).toBeTruthy();
    act(() => screen.getByRole("button", { name: "browse?q=one" }).focus());
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/plugins/test-plugin/browse?q=one",
      ),
    );
    expect(
      screen.getByRole("button", { name: "listing?source=two" }),
    ).toBeTruthy();
  });

  it("preserves plugin-owned right panels with and without a plugin split", async () => {
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "automations",
            title: "Automations",
            icon: "Clock",
            path: "automations",
            component: () => <div>Automations content</div>,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs content with notes sidebar</div>,
            headerContent: () => (
              <button type="button">Collapse notes sidebar</button>
            ),
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: twoPluginSplitLayout(),
      routeContent: docsContent,
    });

    expect(await screen.findByText("Automations content")).toBeTruthy();
    const docsPanelContent = screen.getByText(
      "Docs content with notes sidebar",
    );
    expect(docsPanelContent).toBeTruthy();
    expect(
      screen
        .getAllByTestId("plugin-browser-host")
        .every((host) => host.dataset.flushPageInsets === "false"),
    ).toBe(true);
    expect(docsPanelContent.closest(".isolate")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Collapse notes sidebar" }),
    ).toBeTruthy();
    expect(screen.getByTestId("split-workspace-panel-toggle")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: /Maximize pane/ }),
    ).toHaveLength(2);

    fireEvent.click(screen.getAllByRole("button", { name: "Close pane" })[0]!);

    await waitFor(() =>
      expect(screen.queryByText("Automations content")).toBeNull(),
    );
    expect(
      screen.getByText("Docs content with notes sidebar").closest(".isolate"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Collapse notes sidebar" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close pane" })).toBeTruthy();
    expect(screen.queryByTestId("split-workspace-panel-toggle")).toBeNull();
    const remainingHost = screen.getByTestId("plugin-browser-host");
    expect(remainingHost.dataset.flushPageInsets).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Close pane" }));
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
  });

  it("mounts both panes with independent, threadId-keyed drafts", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-b")).toBeTruthy();

    fireEvent.change(screen.getByTestId("draft-thr-a"), {
      target: { value: "note for A" },
    });

    expect(
      (screen.getByTestId("draft-thr-a") as HTMLTextAreaElement).value,
    ).toBe("note for A");
    expect(
      (screen.getByTestId("draft-thr-b") as HTMLTextAreaElement).value,
    ).toBe("");
  });

  it("replaces the focused pane's content on external navigation without dismantling the layout", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      externalTo: threadPath("thr-c"),
    });
    await screen.findByTestId("pane-thr-b");

    expect(
      screen
        .getAllByTestId(/^pane-thr-/)
        .filter(
          (pane) => pane.getAttribute("data-window-top-left-owner") === "true",
        ),
    ).toEqual([screen.getByTestId("pane-thr-a")]);

    fireEvent.click(screen.getByTestId("external-nav"));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    expect(
      screen
        .getAllByTestId(/^pane-thr-/)
        .filter(
          (pane) => pane.getAttribute("data-window-top-left-owner") === "true",
        ),
    ).toEqual([screen.getByTestId("pane-thr-a")]);
  });

  it("shows the destination thread in the commit that changes the route", async () => {
    renderSplitArea({
      path: threadPath("thr-a"),
      externalTo: threadPath("thr-c"),
    });
    await screen.findByTestId("pane-thr-a");

    fireEvent.click(screen.getByTestId("external-nav"));
    await screen.findByTestId("pane-thr-c");

    expect(
      routeCommits.filter((commit) => commit.path === threadPath("thr-c")),
    ).toEqual([{ path: threadPath("thr-c"), panes: ["pane-thr-c"] }]);
  });

  it("shows the destination thread in a split in the commit that changes the route", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      externalTo: threadPath("thr-c"),
    });
    await screen.findByTestId("pane-thr-b");

    fireEvent.click(screen.getByTestId("external-nav"));
    await screen.findByTestId("pane-thr-c");

    expect(
      routeCommits.filter((commit) => commit.path === threadPath("thr-c")),
    ).toEqual([
      { path: threadPath("thr-c"), panes: ["pane-thr-a", "pane-thr-c"] },
    ]);
  });

  it("opens a created thread in the focused composer pane", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });
    const composerPane = await findComposerPane();

    act(() => composerPane.navigateInPane(createdThread));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("root-compose-view")).toBeNull();
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
  });

  it("replaces the originating composer pane without taking focus after focus moves", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });
    const composerPane = await findComposerPane();
    fireEvent.pointerDown(await screen.findByTestId("pane-thr-a"));
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });

    act(() => composerPane.navigateInPane(createdThread));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("root-compose-view")).toBeNull();
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-a"),
    );
  });

  it("drops a created thread whose originating composer pane has closed", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });
    const composerPane = await findComposerPane();
    fireEvent.pointerDown(await screen.findByTestId("pane-thr-a"));
    act(() => {
      store.set(splitLayoutAtom, {
        root: {
          type: "pane",
          paneId: "pane-1",
          content: threadContent("thr-a"),
        },
        focusedPaneId: "pane-1",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });

    act(() => composerPane.navigateInPane(createdThread));

    expect(store.get(splitLayoutAtom)).toEqual({
      root: { type: "pane", paneId: "pane-1", content: threadContent("thr-a") },
      focusedPaneId: "pane-1",
    });
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-a"),
    );
  });

  it.each([
    ["split", false],
    ["compact", true],
  ] as const)(
    "drops a created thread whose %s composer pane now shows another thread",
    async (_layoutMode, compact) => {
      viewportState.compact = compact;
      const store = renderSplitArea({
        path: "/",
        routeAwareContent: true,
        externalTo: threadPath("thr-b"),
        layout: composerSplitLayout(),
      });
      const composerPane = await findComposerPane();

      fireEvent.click(screen.getByTestId("external-nav"));
      await waitFor(() => {
        expect(screen.queryByTestId("root-compose-view")).toBeNull();
      });
      const layoutBefore = store.get(splitLayoutAtom);

      act(() => composerPane.navigateInPane(createdThread));

      expect(store.get(splitLayoutAtom)).toBe(layoutBefore);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    },
  );

  it("opens a created thread from a compact composer that is still on screen", async () => {
    viewportState.compact = true;
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });
    const composerPane = await findComposerPane();

    act(() => composerPane.navigateInPane(createdThread));

    await waitFor(() => {
      expect(screen.queryByTestId("root-compose-view")).toBeNull();
    });
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
  });

  it("keeps a compact viewer on the thread they opened from another pane", async () => {
    viewportState.compact = true;
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      externalTo: threadPath("thr-a"),
      layout: composerSplitLayout(),
    });
    const composerPane = await findComposerPane();

    fireEvent.click(screen.getByTestId("external-nav"));
    await waitFor(() => {
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    });

    act(() => composerPane.navigateInPane(createdThread));

    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-a"),
    );
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    expect(paneContents(store.get(splitLayoutAtom))).toEqual([
      threadContent("thr-a"),
      threadContent("thr-c"),
    ]);
  });

  it("does not navigate after the workspace has been left", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      leavableWorkspace: true,
      layout: composerSplitLayout(),
    });
    const composerPane = await findComposerPane();

    fireEvent.click(screen.getByTestId("leave-workspace"));
    expect(screen.queryByTestId("root-compose-view")).toBeNull();

    act(() => composerPane.navigateInPane(createdThread));

    expect(screen.getByTestId("location").textContent).toBe("/");
    expect(paneContents(store.get(splitLayoutAtom))).toEqual([
      threadContent("thr-a"),
      threadContent("thr-c"),
    ]);
  });

  it("navigates a focused thread pane to another thread in place", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    await screen.findByTestId("pane-thr-a");
    await act(async () => {});
    const threadPane = paneContextRenders.get("thr-a")?.at(-1);
    if (threadPane === undefined || threadPane === null) {
      throw new Error("Expected pane context for thr-a");
    }

    act(() => threadPane.navigateInPane(createdThread));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-a")).toBeNull();
    expect(screen.getByTestId("pane-thr-b")).toBeTruthy();
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
  });

  it("focuses an already-open pane instead of duplicating on external navigation", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      externalTo: threadPath("thr-a"),
    });
    await screen.findByTestId("pane-thr-b");

    fireEvent.click(screen.getByTestId("external-nav"));

    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("true");
    });
    expect(screen.getByTestId("pane-thr-b").dataset.focused).toBe("false");
    expect(screen.queryAllByTestId(/^pane-/)).toHaveLength(2);
  });

  it("focuses the pane keyboard focus moves into, but not one hidden by maximize", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const draftB = await screen.findByTestId("draft-thr-b");

    act(() => draftB.focus());
    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-b").dataset.focused).toBe("true");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("false");

    act(() => screen.getByTestId("draft-thr-a").focus());
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");

    act(() => draftB.focus());
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
  });

  it("leaves uninvolved panes unrendered and pane callbacks stable when focus moves in a four-pane split", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: fourPaneThreadLayout(),
    });
    for (const suffix of ["a", "b", "c", "d"]) {
      expect(await screen.findByTestId(`pane-thr-${suffix}`)).toBeTruthy();
    }
    await act(async () => {});
    const latestPane = (threadId: string) => {
      const pane = paneContextRenders.get(threadId)?.at(-1);
      if (pane === undefined || pane === null) {
        throw new Error(`Expected pane context for ${threadId}`);
      }
      return pane;
    };
    const threadIds = ["thr-a", "thr-b", "thr-c", "thr-d"];
    const before = new Map(
      threadIds.map((threadId) => [threadId, latestPane(threadId)]),
    );
    const rendersBefore = new Map(
      threadIds.map((threadId) => [
        threadId,
        paneContextRenders.get(threadId)?.length ?? 0,
      ]),
    );

    fireEvent.pointerDown(screen.getByTestId("pane-thr-b"));
    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-b").dataset.focused).toBe("true");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
    expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("false");

    for (const threadId of ["thr-c", "thr-d"]) {
      expect(paneContextRenders.get(threadId)?.length).toBe(
        rendersBefore.get(threadId),
      );
      expect(latestPane(threadId)).toBe(before.get(threadId));
    }
    for (const threadId of threadIds) {
      const previous = before.get(threadId);
      const next = latestPane(threadId);
      expect(next.onRequestClose).toBe(previous?.onRequestClose);
      expect(next.onToggleMaximize).toBe(previous?.onToggleMaximize);
      expect(next.onMoveToSide).toBe(previous?.onMoveToSide);
      expect(next.navigateInPane).toBe(previous?.navigateInPane);
      expect(next.beginPaneDrag).toBe(previous?.beginPaneDrag);
    }
  });

  it("moves maximization to the newly focused pane in a four-pane split", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: fourPaneThreadLayout(),
    });
    await screen.findByTestId("pane-thr-d");
    const latestPane = (threadId: string) =>
      paneContextRenders.get(threadId)?.at(-1) ?? null;

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await waitFor(() => expect(latestPane("thr-a")?.isMaximized).toBe(true));
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");

    act(() => {
      expect(commandHandlers.get("pane.focus.next")?.()).toBe(true);
    });
    await waitFor(() => {
      expect(latestPane("thr-b")?.isMaximized).toBe(true);
      expect(latestPane("thr-b")?.isFocused).toBe(true);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(latestPane("thr-a")?.isMaximized).toBe(false);
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-2");
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
  });

  it.each([
    ["pane.focus.right", "row"],
    ["pane.focus.down", "col"],
    ["pane.focus.next", "row"],
    ["pane.focus.previous", "row"],
    ["pane.focus.2", "row"],
  ] as const)(
    "%s transfers typing focus without changing drafts or selection",
    async (command, dir) => {
      renderSplitArea({
        path: threadPath("thr-a"),
        layout: twoPaneLayout("pane-1", dir),
      });
      const source = await screen.findByTestId("draft-thr-a");
      const destination = screen.getByTestId(
        "draft-thr-b",
      ) as HTMLTextAreaElement;
      fireEvent.change(destination, { target: { value: "destination draft" } });
      destination.setSelectionRange(3, 7);
      source.focus();
      act(() => {
        expect(commandHandlers.get(command)?.()).toBe(true);
      });
      await waitFor(() => expect(document.activeElement).toBe(destination));
      expect(destination.value).toBe("destination draft");
      expect([destination.selectionStart, destination.selectionEnd]).toEqual([
        3, 7,
      ]);
      fireEvent.pointerDown(source);
      await waitFor(() =>
        expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("true"),
      );
      expect(document.activeElement).toBe(destination);
    },
  );

  it("focuses the same numbered pane and transfers focus when maximized", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const source = await screen.findByTestId("draft-thr-a");
    const target = screen.getByTestId("draft-thr-b");
    screen.getByTestId("close-thr-a").focus();
    act(() => {
      commandHandlers.get("pane.focus.1")?.();
    });
    await waitFor(() => expect(document.activeElement).toBe(source));
    act(() => {
      store.set(maximizedPaneIdAtom, "pane-1");
    });
    act(() => {
      commandHandlers.get("pane.focus.right")?.();
    });
    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(
      target.closest("[data-split-pane-id]")?.getAttribute("aria-hidden"),
    ).toBeNull();
    act(() => {
      commandHandlers.get("pane.focus.left")?.();
    });
    await waitFor(() => expect(document.activeElement).toBe(source));
  });

  it.each([false, true])(
    "handles a late composer and cancels pending focus on pointer activity: %s",
    async (cancel) => {
      renderSplitArea({
        path: threadPath("thr-a"),
        layout: twoPaneLayout("pane-1"),
      });
      const source = await screen.findByTestId("draft-thr-a");
      const target = screen.getByTestId("draft-thr-b") as HTMLTextAreaElement;
      target.disabled = true;
      source.focus();
      act(() => {
        commandHandlers.get("pane.focus.next")?.();
      });
      const root = target.closest("[data-split-pane-id]");
      await waitFor(() => expect(document.activeElement).toBe(root));
      if (cancel) fireEvent.pointerDown(root!);
      target.disabled = false;
      if (cancel) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
        });
        expect(document.activeElement).toBe(root);
      } else {
        await waitFor(() => expect(document.activeElement).toBe(target));
      }
    },
  );

  it("focuses plugin content controls instead of pane chrome", async () => {
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <input aria-label="Search docs" />,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-1";
    renderSplitArea({
      path: threadPath("thr-a"),
      layout,
      routeAwareContent: true,
    });
    (await screen.findByTestId("draft-thr-a")).focus();
    act(() => {
      commandHandlers.get("pane.focus.next")?.();
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Search docs" }),
      ),
    );
  });

  it("restores eight successive default-right opens, then focuses and closes with valid URL state", async () => {
    window.localStorage.setItem(
      SPLIT_LAYOUT_STORAGE_KEY,
      serializeSplitLayout(eightPaneThreadLayout()),
    );

    const store = renderSplitArea({ path: threadPath("thr-h") });

    for (const suffix of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      expect(await screen.findByTestId(`pane-thr-${suffix}`)).toBeTruthy();
    }
    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(8);
    expect(screen.getByTestId("pane-thr-h").dataset.focused).toBe("true");

    fireEvent.pointerDown(screen.getByTestId("pane-thr-f"));
    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-f").dataset.focused).toBe("true");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-f"),
      );
    });

    fireEvent.click(screen.getByTestId("close-thr-f"));
    await waitFor(() => {
      expect(screen.queryByTestId("pane-thr-f")).toBeNull();
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-g"),
      );
    });
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-7");
    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(7);
  });

  it("carves a plugin pane drag handle out of the macOS window-drag region", async () => {
    const desktopInfo: BbDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };
    window.bbDesktop = createBbDesktopApi(desktopInfo);
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs panel</div>,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: pluginSplitLayout(),
      routeContent: docsContent,
    });

    const title = await screen.findByText("Docs");
    const dragHandle = title.parentElement?.parentElement;
    expect(dragHandle?.className).toContain("[app-region:no-drag]");
    expect(dragHandle?.className).toContain("[-webkit-app-region:no-drag]");
  });

  it("makes only top-row split headers desktop window-drag regions", async () => {
    const desktopInfo: BbDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };
    window.bbDesktop = createBbDesktopApi(desktopInfo);
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: ["top-left", "bottom-left", "top-right", "bottom-right"].map(
          (path) => ({
            id: path,
            title: path,
            icon: "FileText",
            path,
            component: () => <div>{path} panel</div>,
          }),
        ),
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/test-plugin/bottom-right",
      layout: fourPanePluginLayout(),
      routeContent: pluginContent("bottom-right"),
    });

    for (const path of ["top-left", "top-right"]) {
      const header = (await screen.findByText(path)).closest("header");
      expect(header?.className).toContain("[app-region:drag]");
      expect(header?.className).toContain("[-webkit-app-region:drag]");
    }
    for (const path of ["bottom-left", "bottom-right"]) {
      const header = (await screen.findByText(path)).closest("header");
      expect(header?.className).not.toContain("[app-region:drag]");
      expect(header?.className).not.toContain("[-webkit-app-region:drag]");
    }
  });

  it("gives only bottom-row split panes the shell's bottom inset", async () => {
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: ["top-left", "bottom-left", "top-right", "bottom-right"].map(
          (path) => ({
            id: path,
            title: path,
            icon: "FileText",
            path,
            component: () => <div>{path} panel</div>,
          }),
        ),
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/test-plugin/bottom-right",
      layout: fourPanePluginLayout(),
      routeContent: pluginContent("bottom-right"),
    });

    const paneClassName = async (path: string) =>
      (await screen.findByText(`${path} panel`)).closest("[data-split-pane-id]")
        ?.className;
    for (const path of ["top-left", "top-right"]) {
      expect(await paneClassName(path)).toContain(
        "[--bb-content-bottom-inset:0px]",
      );
    }
    for (const path of ["bottom-left", "bottom-right"]) {
      expect(await paneClassName(path)).not.toContain(
        "--bb-content-bottom-inset",
      );
    }
  });

  it("reserves collapsed window-left chrome only for the structural top-left plugin pane", async () => {
    const desktopInfo: BbDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };
    window.bbDesktop = createBbDesktopApi(desktopInfo);
    sidebarState.showing = false;
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: ["top-left", "bottom-left", "top-right", "bottom-right"].map(
          (path) => ({
            id: path,
            title: path,
            icon: "FileText",
            path,
            component: () => <div>{path} panel</div>,
          }),
        ),
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/test-plugin/bottom-right",
      layout: fourPanePluginLayout(),
      routeContent: pluginContent("bottom-right"),
    });

    const contentRow = async (path: string) =>
      (await screen.findByText(path))
        .closest("header")
        ?.querySelector('[data-testid="app-page-header-content-row"]');
    expect((await contentRow("top-left"))?.className).toContain(
      "pl-(--bb-macos-collapsed-top-left-reserve)",
    );
    for (const path of ["top-right", "bottom-left", "bottom-right"]) {
      expect((await contentRow(path))?.className).not.toContain(
        "pl-(--bb-macos-collapsed-top-left-reserve)",
      );
    }

    expect(screen.getAllByRole("button", { name: /Full Screen/ })).toHaveLength(
      4,
    );
  });

  it("assigns exactly one top-left owner through eight-pane structural changes", async () => {
    for (const threadId of [
      "thr-c",
      "thr-d",
      "thr-e",
      "thr-f",
      "thr-g",
      "thr-h",
    ]) {
      threadStore.set(threadId, { archivedAt: null, deletedAt: null });
    }
    const initialLayout = eightPaneThreadLayout();
    const store = renderSplitArea({
      path: threadPath("thr-h"),
      layout: initialLayout,
    });
    await screen.findByTestId("pane-thr-h");

    const owners = () =>
      screen
        .getAllByTestId(/^pane-thr-/)
        .filter(
          (pane) => pane.getAttribute("data-window-top-left-owner") === "true",
        );
    expect(owners()).toHaveLength(1);
    expect(owners()[0]?.getAttribute("data-testid")).toBe("pane-thr-a");

    const moved = movePane(initialLayout, "pane-8", "pane-1", "left");
    store.set(splitLayoutAtom, moved);
    await waitFor(() => expect(owners()).toHaveLength(1));
    expect(owners()[0]?.getAttribute("data-testid")).toBe("pane-thr-h");

    fireEvent.click(screen.getByTestId("close-thr-h"));
    await waitFor(() => expect(screen.queryByTestId("pane-thr-h")).toBeNull());
    expect(owners()).toHaveLength(1);
    expect(owners()[0]?.getAttribute("data-testid")).toBe("pane-thr-a");
  });

  it("places plugin header actions before the pane close button", async () => {
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs panel</div>,
            headerContent: () => (
              <button type="button">Toggle docs sidebar</button>
            ),
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: pluginSplitLayout(),
      routeContent: docsContent,
    });

    const toggle = await screen.findByRole("button", {
      name: "Toggle docs sidebar",
    });
    const close = screen.getByRole("button", { name: "Close pane" });
    const closeIcon = close.querySelector('[data-icon="ClosePluginPane"]');
    expect(closeIcon).not.toBeNull();
    expect(
      [...(closeIcon?.querySelectorAll("path") ?? [])].map((path) =>
        path.getAttribute("d"),
      ),
    ).toEqual(["M18.9991 19L5 5.00098", "M19 5L5.00092 18.999"]);
    expect(
      toggle.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("reserves the window toggle corner for a plugin pane at the top right", async () => {
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs panel</div>,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/",
      layout: {
        root: {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            { type: "pane", paneId: "pane-docs", content: docsContent },
            { type: "pane", paneId: "pane-new", content: newThreadContent },
          ],
        },
        focusedPaneId: "pane-new",
      },
      routeContent: newThreadContent,
    });

    await screen.findByText("Docs panel");
    expect(screen.getByTestId("split-workspace-panel-toggle")).toBeTruthy();
    const [pluginClose] = screen.getAllByRole("button", { name: "Close pane" });
    const reserve = pluginClose?.parentElement?.nextElementSibling;
    expect(reserve?.tagName).toBe("SPAN");
    expect(reserve?.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(
      screen.getAllByRole("button", { name: /Maximize pane/ })[0]!,
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Close pane" })[0]?.parentElement
          ?.nextElementSibling,
      ).toBeNull(),
    );
  });

  it("drops the corner reserve once an open panel hosts the toggle", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-1";
    renderSplitArea({
      path: threadPath("thr-a"),
      layout,
      routeAwareContent: true,
    });

    const pluginClose = await screen.findByRole("button", {
      name: "Close pane",
    });
    expect(pluginClose.nextElementSibling).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hide right panel" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Close pane" }).nextElementSibling
          ?.tagName,
      ).toBe("SPAN"),
    );
  });

  it("uses page-owned breadcrumbs in the split-owned plugin header", async () => {
    setPluginSlotRegistrations(
      "automations",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "automations",
            title: "Automations",
            icon: "Clock",
            path: "automations",
            component: () => <div>Automation detail</div>,
            experimental_usePageTitle: () => ({
              breadcrumbs: [
                { label: "Installed", to: "/plugins/automations/automations" },
                { label: "Weekly review" },
              ],
            }),
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    const content: PaneContent = {
      kind: "plugin-panel",
      pluginId: "automations",
      panelPath: "automations",
      subPath: "proj_personal/weekly-review",
    };
    renderSplitArea({
      path: "/plugins/automations/automations/proj_personal/weekly-review",
      layout: {
        root: { type: "pane", paneId: "pane-automation", content },
        focusedPaneId: "pane-automation",
      },
      routeContent: content,
    });

    const breadcrumb = await screen.findByRole("navigation", {
      name: "Breadcrumb",
    });
    expect(breadcrumb.textContent).toContain("Installed");
    expect(breadcrumb.textContent).toContain("Weekly review");
    expect(screen.getByText("Automations")).toBeTruthy();

    fireEvent.click(screen.getByRole("link", { name: "Installed" }));
    expect(screen.getByTestId("location").textContent).toBe(
      "/plugins/automations/automations",
    );
  });

  it("keeps the plugin page header in place while the plugin registers its panel", async () => {
    const content: PaneContent = {
      kind: "plugin-panel",
      pluginId: "automations",
      panelPath: "automations",
      subPath: "",
    };
    renderSplitArea({
      path: "/plugins/automations/automations",
      layout: {
        root: { type: "pane", paneId: "pane-automation", content },
        focusedPaneId: "pane-automation",
      },
      routeContent: content,
    });

    const paneContent = await waitFor(() => {
      const element = document.querySelector("[data-pane-content]");
      expect(element).not.toBeNull();
      return element;
    });
    const header = paneContent?.previousElementSibling;
    expect(header?.tagName).toBe("HEADER");
    expect(screen.getByRole("status", { name: "Loading page" })).toBeTruthy();

    act(() => {
      setPluginSlotRegistrations(
        "automations",
        makePluginRegistrationSet({
          navPanels: [
            {
              id: "automations",
              title: "Automations",
              icon: "Clock",
              path: "automations",
              component: () => <div>Automation list</div>,
            },
          ],
          threadPanelActions: [],
          pendingInteractions: [],
          sidebarFooterActions: [],
          fileOpeners: [],
        }),
      );
    });

    expect(await screen.findByText("Automation list")).toBeTruthy();
    expect(screen.getByText("Automations")).toBeTruthy();
    expect(document.querySelector("[data-pane-content]")).toBe(paneContent);
    expect(paneContent?.previousElementSibling).toBe(header);
  });

  it("ignores a layout written by another tab (issue #873)", async () => {
    renderSplitArea({ path: threadPath("thr-a") });
    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();

    const otherTabLayout = serializeSplitLayout({
      root: { type: "pane", paneId: "pane-1", content: threadContent("thr-b") },
      focusedPaneId: "pane-1",
    });
    window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, otherTabLayout);
    fireEvent(
      window,
      new StorageEvent("storage", {
        key: SPLIT_LAYOUT_STORAGE_KEY,
        newValue: otherTabLayout,
        storageArea: window.localStorage,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
    expect(screen.queryAllByTestId(/^pane-/)).toHaveLength(1);
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
  });

  it("falls back to a single pane from the route when persisted state is malformed", async () => {
    window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, "not json");
    renderSplitArea({ path: threadPath("thr-a") });

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryAllByTestId(/^pane-/)).toHaveLength(1);
  });

  it("offers no close on the only thread", async () => {
    renderSplitArea({
      path: threadPath("thr-a"),
      routeAwareContent: true,
    });

    await screen.findByTestId("pane-thr-a");
    expect(screen.queryByTestId("close-thr-a")).toBeNull();
  });

  it("closes the only plugin page into the new-thread page", async () => {
    registerDocsPanel();
    const store = renderSplitArea({
      path: "/plugins/docs/docs",
      routeAwareContent: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Close pane" }));

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
    expect(screen.getByTestId("root-compose-view")).toBeTruthy();
    expect(listPanes(store.get(splitLayoutAtom)!.root)[0]?.content).toEqual(
      newThreadContent,
    );
    expect(screen.queryByRole("button", { name: "Close pane" })).toBeNull();
  });

  it("shows close on a compact plugin page", async () => {
    registerDocsPanel();
    viewportState.compact = true;
    renderSplitArea({
      path: "/plugins/docs/docs",
      routeAwareContent: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Close pane" }));

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
    expect(screen.getByTestId("root-compose-view")).toBeTruthy();
  });

  it("moves the URL to the surviving pane when the focused pane is closed", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });
    await screen.findByTestId("pane-thr-b");

    fireEvent.click(screen.getByTestId("close-thr-b"));

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
  });

  it.each(["pane-1", "pane-2"] as const)(
    "keeps archived threads in a restored split focused on %s",
    async (focusedPaneId) => {
      threadStore.set("thr-b", { archivedAt: 123, deletedAt: null });
      const path = threadPath(focusedPaneId === "pane-1" ? "thr-a" : "thr-b");
      const store = renderSplitArea({
        path,
        layout: twoPaneLayout(focusedPaneId),
      });

      expect(await screen.findByTestId("pane-thr-b")).toBeTruthy();
      expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
      expect(screen.getByTestId("location").textContent).toBe(path);
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe(focusedPaneId);
      expect(threadStore.get("thr-b")?.archivedAt).toBe(123);
    },
  );

  it("keeps an archived thread when navigating over an active thread in the same pane", async () => {
    threadStore.set("thr-c", { archivedAt: 123, deletedAt: null });
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      externalTo: threadPath("thr-c"),
    });

    expect(await screen.findByTestId("pane-thr-b")).toBeTruthy();
    fireEvent.click(screen.getByTestId("external-nav"));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
    expect(threadStore.get("thr-c")?.archivedAt).toBe(123);
  });

  it("prunes a stale focused pane and moves focus + URL to the survivor", async () => {
    threadStore.set("thr-b", { archivedAt: null, deletedAt: 456 });
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });

    await waitFor(() => {
      expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    });
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
  });
});

describe("SplitThreadArea compact breakpoint crossings", () => {
  function singleThreadLayout(threadId = "thr-a"): SplitLayout {
    return {
      root: {
        type: "pane",
        paneId: "pane-1",
        content: threadContent(threadId),
      },
      focusedPaneId: "pane-1",
    };
  }

  function latestPaneContext(threadId: string): PaneContextValue {
    const pane = paneContextRenders.get(threadId)?.at(-1);
    if (pane === undefined || pane === null) {
      throw new Error(`Expected pane context for ${threadId}`);
    }
    return pane;
  }

  function paneChrome(pane: PaneContextValue) {
    return {
      paneId: pane.paneId,
      isFocused: pane.isFocused,
      isSplitPane: pane.isSplitPane,
      secondaryPanelHost: pane.secondaryPanelHost,
      reservesWindowPanelToggle: pane.reservesWindowPanelToggle,
      canClose: pane.onRequestClose !== null,
      isMaximized: pane.isMaximized,
      canMaximize: pane.onToggleMaximize !== null,
      canMove: pane.onMoveToSide !== undefined,
      isBoundedPane: pane.isBoundedPane,
      isTopRow: pane.isTopRow,
      ownsWindowTopLeft: pane.ownsWindowTopLeft,
      canDrag: pane.beginPaneDrag !== undefined,
    };
  }

  it("keeps one thread pane mounted with draft, focus, selection and scroll across crossings", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: singleThreadLayout(),
    });
    const pane = await screen.findByTestId("pane-thr-a");
    const textarea = screen.getByTestId<HTMLTextAreaElement>("draft-thr-a");
    fireEvent.change(textarea, { target: { value: "unsent draft" } });
    textarea.focus();
    textarea.setSelectionRange(2, 7);
    const scroller = screen.getByTestId("scroll-thr-a");
    scroller.scrollTop = 40;

    for (const compact of [true, false, true, false]) {
      setCompactViewport(compact);
      expect(screen.getByTestId("pane-thr-a")).toBe(pane);
      expect(screen.getByTestId("draft-thr-a")).toBe(textarea);
      expect(textarea.value).toBe("unsent draft");
      expect(document.activeElement).toBe(textarea);
      expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 7]);
      expect(scroller.scrollTop).toBe(40);
    }
    expect(paneMounts.get("thr-a")).toBe(1);
    expect(store.get(splitLayoutAtom)).toEqual(singleThreadLayout());
  });

  it("gives the single thread pane the same chrome on both sides of the breakpoint", async () => {
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: singleThreadLayout(),
    });
    await screen.findByTestId("pane-thr-a");
    const desktop = paneChrome(latestPaneContext("thr-a"));
    setCompactViewport(true);
    const compact = paneChrome(latestPaneContext("thr-a"));

    expect(compact).toEqual(desktop);
    expect(compact).toEqual({
      paneId: "pane-1",
      isFocused: true,
      isSplitPane: false,
      secondaryPanelHost: null,
      reservesWindowPanelToggle: false,
      canClose: false,
      isMaximized: false,
      canMaximize: false,
      canMove: false,
      isBoundedPane: false,
      isTopRow: true,
      ownsWindowTopLeft: true,
      canDrag: false,
    });
    expect(screen.queryByTestId("maximize-thr-a")).toBeNull();
  });

  it("follows compact route navigation to another thread without a stale frame", async () => {
    viewportState.compact = true;
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: singleThreadLayout(),
      externalTo: threadPath("thr-b"),
    });
    await screen.findByTestId("pane-thr-a");
    fireEvent.click(screen.getByTestId("external-nav"));

    expect(screen.getByTestId("pane-thr-b")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-a")).toBeNull();
    await waitFor(() =>
      expect(paneContents(store.get(splitLayoutAtom))).toEqual([
        threadContent("thr-b"),
      ]),
    );
  });

  function threadDraft(threadId: string) {
    return getPromptDraftAccessor({
      kind: "thread",
      projectId: PERSONAL_PROJECT_ID,
      threadId,
    });
  }

  function threadDraftKey(threadId: string): string {
    return threadDraft(threadId).storageKey;
  }

  function threadDraftText(threadId: string): string {
    return threadDraft(threadId).getCurrent().text;
  }

  function pluginComposer() {
    const element = screen.getByTestId("plugin-composer");
    return {
      element,
      scopeThreadId: element.dataset.scopeThread,
      key: element.dataset.key,
      text: screen.getByTestId("plugin-composer-text").textContent,
    };
  }

  it("keeps the plugin composer scoped to the thread across crossings", async () => {
    composerScopeProbe.active = true;
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: singleThreadLayout(),
    });
    await screen.findByTestId("pane-thr-a");
    const consumer = pluginComposer().element;
    expect(pluginComposer()).toMatchObject({
      scopeThreadId: "thr-a",
      key: threadDraftKey("thr-a"),
      text: "",
    });

    setCompactViewport(true);
    expect(pluginComposer().element).toBe(consumer);
    expect(pluginComposer()).toMatchObject({
      scopeThreadId: "thr-a",
      key: threadDraftKey("thr-a"),
    });
    act(() => {
      fireEvent.click(screen.getByTestId("plugin-composer-replace"));
    });
    expect(threadDraftText("thr-a")).toBe("plugin edit for thr-a");
    expect(screen.getByTestId<HTMLTextAreaElement>("draft-thr-a").value).toBe(
      "plugin edit for thr-a",
    );
    expect(pluginComposer().text).toBe("plugin edit for thr-a");

    setCompactViewport(false);
    expect(pluginComposer().element).toBe(consumer);
    expect(pluginComposer()).toMatchObject({
      scopeThreadId: "thr-a",
      key: threadDraftKey("thr-a"),
      text: "plugin edit for thr-a",
    });
    expect(threadDraftText("thr-b")).toBe("");
  });

  it("opens a thread from the compact composer without remounting it", async () => {
    viewportState.compact = true;
    const store = renderSplitArea({
      path: "/",
      layout: {
        root: { type: "pane", paneId: "pane-1", content: newThreadContent },
        focusedPaneId: "pane-1",
      },
      routeAwareContent: true,
      externalTo: threadPath("thr-a"),
    });
    await screen.findByTestId("root-compose-view");
    fireEvent.click(screen.getByTestId("external-nav"));

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();
    await waitFor(() =>
      expect(paneContents(store.get(splitLayoutAtom))).toEqual([
        threadContent("thr-a"),
      ]),
    );
    expect(paneMounts.get("thr-a")).toBe(1);
    expect(latestPaneContext("thr-a").paneId).toBe("pane-1");
    expect(latestPaneContext("thr-a").onRequestClose).toBeNull();
  });

  it("keeps one new-thread composer mounted with focus and selection across crossings", async () => {
    renderSplitArea({ path: "/", routeContent: newThreadContent });
    const composer = await screen.findByTestId("root-compose-view");
    const textarea =
      screen.getByTestId<HTMLTextAreaElement>("draft-new-thread");
    fireEvent.change(textarea, { target: { value: "new thread draft" } });
    textarea.focus();
    textarea.setSelectionRange(4, 10);

    for (const compact of [true, false, true, false]) {
      setCompactViewport(compact);
      expect(screen.getByTestId("root-compose-view")).toBe(composer);
      expect(document.activeElement).toBe(textarea);
      expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([4, 10]);
      const pane = await findComposerPane();
      expect(pane.paneId).toBe("pane-1");
      expect(pane.onRequestClose).toBeNull();
    }
    expect(paneMounts.get("new-thread")).toBe(1);
  });
});

function UnsavedPluginForm() {
  const [value, setValue] = useState("");
  return (
    <input
      data-testid="plugin-form-input"
      value={value}
      onChange={(event) => setValue(event.target.value)}
    />
  );
}

describe("SplitThreadArea single-pane breakpoint contract", () => {
  const SINGLE_PANE_SURFACES: ReadonlyArray<{
    name: string;
    path: string;
    content: PaneContent;
    rootTestId: string;
  }> = [
    {
      name: "thread",
      path: threadPath("thr-a"),
      content: threadContent("thr-a"),
      rootTestId: "pane-thr-a",
    },
    {
      name: "new thread",
      path: "/",
      content: newThreadContent,
      rootTestId: "root-compose-view",
    },
    {
      name: "plugin navigation panel",
      path: "/plugins/docs/docs",
      content: docsContent,
      rootTestId: "plugin-browser-host",
    },
  ];

  it.each(SINGLE_PANE_SURFACES)(
    "keeps a single $name pane mounted across compact breakpoint crossings",
    async ({ path, content, rootTestId }) => {
      setPluginSlotRegistrations(
        "docs",
        makePluginRegistrationSet({
          navPanels: [
            {
              id: "docs",
              title: "Docs",
              icon: "FileText",
              path: "docs",
              component: UnsavedPluginForm,
            },
          ],
        }),
      );
      renderSplitArea({
        path,
        layout: {
          root: { type: "pane", paneId: "pane-1", content },
          focusedPaneId: "pane-1",
        },
        routeAwareContent: true,
      });
      const root = await screen.findByTestId(rootTestId);
      const input = screen.queryByTestId<HTMLInputElement>("plugin-form-input");
      expect(input !== null).toBe(content.kind === "plugin-panel");
      if (input !== null)
        fireEvent.change(input, { target: { value: "unsaved plugin form" } });

      for (const compact of [true, false, true, false]) {
        setCompactViewport(compact);
        expect(screen.getByTestId(rootTestId)).toBe(root);
        if (input !== null) {
          expect(screen.getByTestId("plugin-form-input")).toBe(input);
          expect(input.value).toBe("unsaved plugin form");
        }
      }
    },
  );
});
