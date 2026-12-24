import type { ThreadRoutePathArgs } from "@/lib/route-paths";
import type { ThreadOpenSplit, ThreadPaneAction } from "@bb/server-contract";
import {
  countPanes,
  findPane,
  findPaneByContent,
  findPaneByThread,
  isSamePaneContent,
  MAX_PANES,
  replacePaneContent,
  setFocus,
  splitPane,
} from "@/lib/split-layout";
import { decideThreadDrop, type SplitZone } from "@/lib/split-drag";
import type { PaneContent, SplitLayout } from "@/lib/split-layout";
import { matchPath } from "react-router-dom";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  APP_ROOT_ROUTE_PATH,
  getPluginDetailRoutePath,
  getPluginPanelRoutePathFromUrlSubPath,
  getRootComposeRoutePath,
  getThreadLocationPath,
  PLUGIN_DETAIL_ROUTE_PATH,
  PLUGIN_PANEL_ROUTE_PATH,
} from "@/lib/route-paths";

const FIRST_PANE_ID = "pane-1";
const SPLITTABLE_THREAD_ROUTE_PATH = "/projects/:projectId/threads/:threadId";
const SPLITTABLE_PERSONAL_THREAD_ROUTE_PATH = "/threads/:threadId";

export function threadPaneContent(thread: ThreadRoutePathArgs): PaneContent {
  return {
    kind: "thread",
    projectId: thread.projectId,
    threadId: thread.threadId,
  };
}

export function createSinglePaneLayout(
  thread: ThreadRoutePathArgs,
): SplitLayout {
  return {
    root: {
      type: "pane",
      paneId: FIRST_PANE_ID,
      content: threadPaneContent(thread),
    },
    focusedPaneId: FIRST_PANE_ID,
  };
}

function createSinglePaneContentLayout(content: PaneContent): SplitLayout {
  return {
    root: { type: "pane", paneId: FIRST_PANE_ID, content },
    focusedPaneId: FIRST_PANE_ID,
  };
}

export function paneContentRoute(content: PaneContent): string {
  if (content.kind === "thread") {
    return getThreadLocationPath(content);
  }
  if (content.kind === "new-thread") {
    return getRootComposeRoutePath();
  }
  if (content.kind === "plugin-detail") {
    return getPluginDetailRoutePath({ pluginId: content.pluginId });
  }
  const pathname = getPluginPanelRoutePathFromUrlSubPath({
    pluginId: content.pluginId,
    path: content.panelPath,
    urlSubPath: content.subPath,
  });
  return pathname + (content.search ?? "");
}

function decodePluginRouteParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function paneContentForPathname(
  pathname: string,
  search = "",
): PaneContent | null {
  if (pathname === APP_ROOT_ROUTE_PATH) {
    return { kind: "new-thread" };
  }
  const thread = matchPath(
    { path: SPLITTABLE_THREAD_ROUTE_PATH, end: false },
    pathname,
  );
  if (thread?.params.projectId && thread.params.threadId) {
    return {
      kind: "thread",
      projectId: thread.params.projectId,
      threadId: thread.params.threadId,
    };
  }
  const personalThread = matchPath(
    { path: SPLITTABLE_PERSONAL_THREAD_ROUTE_PATH, end: false },
    pathname,
  );
  if (personalThread?.params.threadId) {
    return {
      kind: "thread",
      projectId: PERSONAL_PROJECT_ID,
      threadId: personalThread.params.threadId,
    };
  }
  const detail = matchPath(PLUGIN_DETAIL_ROUTE_PATH, pathname);
  if (detail?.params.pluginId) {
    return {
      kind: "plugin-detail",
      pluginId: decodePluginRouteParam(detail.params.pluginId),
    };
  }
  const panel = matchPath(PLUGIN_PANEL_ROUTE_PATH, pathname);
  if (panel?.params.pluginId && panel.params.panelPath) {
    return {
      kind: "plugin-panel",
      pluginId: decodePluginRouteParam(panel.params.pluginId),
      panelPath: decodePluginRouteParam(panel.params.panelPath),
      subPath: panel.params["*"] ?? "",
      ...(search ? { search } : {}),
    };
  }
  return null;
}

export function reconcileLayoutForContent(
  layout: SplitLayout | null,
  content: PaneContent,
): SplitLayout {
  if (layout === null) {
    return createSinglePaneContentLayout(content);
  }
  const existing = findPaneByContent(layout.root, content);
  if (existing !== null) {
    const withRouteState =
      existing.content.kind === "plugin-panel" &&
      content.kind === "plugin-panel" &&
      (existing.content.subPath !== content.subPath ||
        existing.content.search !== content.search)
        ? replacePaneContent(layout, existing.paneId, content)
        : layout;
    return withRouteState.focusedPaneId === existing.paneId
      ? withRouteState
      : setFocus(withRouteState, existing.paneId);
  }
  return replacePaneContent(layout, layout.focusedPaneId, content);
}

export function replaceOriginPaneContent(
  layout: SplitLayout,
  paneId: string,
  originContent: PaneContent,
  content: PaneContent,
): SplitLayout | null {
  const pane = findPane(layout.root, paneId);
  if (pane === null || !isSamePaneContent(pane.content, originContent)) {
    return null;
  }
  return {
    ...replacePaneContent(layout, paneId, content),
    focusedPaneId: layout.focusedPaneId,
  };
}

export function focusedPaneRoute(layout: SplitLayout): string | null {
  const focused = findPane(layout.root, layout.focusedPaneId);
  return focused === null ? null : paneContentRoute(focused.content);
}

function threadOpenSplitZone(split: ThreadOpenSplit): SplitZone {
  return split === "replace" ? "center" : split === "down" ? "bottom" : split;
}

export function applyThreadOpenToLayout(
  layout: SplitLayout | null,
  thread: ThreadRoutePathArgs,
  split: ThreadOpenSplit,
): SplitLayout {
  if (layout === null) {
    return createSinglePaneLayout(thread);
  }
  const existing = findPaneByThread(
    layout.root,
    thread.projectId,
    thread.threadId,
  );
  const decision = decideThreadDrop({
    zone: threadOpenSplitZone(split),
    threadAlreadyOpen: existing !== null,
    atMaxPanes: countPanes(layout.root) >= MAX_PANES,
  });
  if (existing !== null) {
    return layout.focusedPaneId === existing.paneId
      ? layout
      : setFocus(layout, existing.paneId);
  }
  const content = threadPaneContent(thread);
  return decision.zone === "center"
    ? replacePaneContent(layout, layout.focusedPaneId, content)
    : splitPane(layout, layout.focusedPaneId, decision.zone, content);
}

export function applyThreadOpenPreservingThreads(
  layout: SplitLayout | null,
  thread: ThreadRoutePathArgs,
): SplitLayout {
  if (layout === null) {
    return createSinglePaneLayout(thread);
  }
  const existing = findPaneByThread(
    layout.root,
    thread.projectId,
    thread.threadId,
  );
  if (existing !== null) {
    return layout.focusedPaneId === existing.paneId
      ? layout
      : setFocus(layout, existing.paneId);
  }
  const blankPane = findPaneByContent(layout.root, { kind: "new-thread" });
  if (blankPane !== null) {
    return setFocus(
      replacePaneContent(layout, blankPane.paneId, threadPaneContent(thread)),
      blankPane.paneId,
    );
  }
  return applyThreadOpenToLayout(layout, thread, "right");
}

interface ThreadPaneActionLayoutResult {
  layout: SplitLayout;
  maximizedPaneId: string | null;
  dimInactiveSplits: boolean | null;
}

export function applyThreadPaneActionToLayout(
  layout: SplitLayout,
  maximizedPaneId: string | null,
  thread: ThreadRoutePathArgs,
  action: ThreadPaneAction,
): ThreadPaneActionLayoutResult {
  const pane = findPaneByThread(layout.root, thread.projectId, thread.threadId);
  if (pane === null || countPanes(layout.root) < 2) {
    return { layout, maximizedPaneId, dimInactiveSplits: null };
  }
  if (action === "spotlight" || action === "clear-spotlight") {
    return {
      layout:
        layout.focusedPaneId === pane.paneId
          ? layout
          : setFocus(layout, pane.paneId),
      maximizedPaneId,
      dimInactiveSplits: action === "spotlight",
    };
  }
  if (action === "restore") {
    return {
      layout,
      maximizedPaneId: maximizedPaneId === pane.paneId ? null : maximizedPaneId,
      dimInactiveSplits: null,
    };
  }
  if (action === "toggle" && maximizedPaneId === pane.paneId) {
    return { layout, maximizedPaneId: null, dimInactiveSplits: null };
  }
  return {
    layout:
      layout.focusedPaneId === pane.paneId
        ? layout
        : setFocus(layout, pane.paneId),
    maximizedPaneId: pane.paneId,
    dimInactiveSplits: null,
  };
}
