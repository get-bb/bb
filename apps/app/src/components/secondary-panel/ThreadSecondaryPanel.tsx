import {
  type CSSProperties,
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAtomValue } from "jotai";
import { CORE_PLUGIN_ID } from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { SecondaryPanelContentSkeleton } from "./SecondaryPanelContentSkeleton";
import { TabVisibleContext } from "./tab-visibility";
import { Panel, PanelResizeHandle } from "react-resizable-panels";
import { Button } from "@bb/shared-ui/button";
import { HEADER_PANE_ACTION_ICON_BUTTON_CLASS } from "@/components/layout/AppPageHeader";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@bb/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  getPanelCollapseTransitionClass,
  usePanelCollapseTransitionsReadyContext,
  PANEL_RESIZE_HANDLE_LAYER_CLASS,
  PANEL_RESIZE_HIT_TARGET_CLASS,
} from "./panelTransitionTokens";
import {
  PANEL_SCROLL_SLOT_CLASS,
  PANEL_TAB_CONTROL_CLASS,
  SECONDARY_PANEL_TOP_CHROME_BACKGROUND_CLASS,
} from "./panelChromeClasses";
import {
  CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";
import {
  RIGHT_PANEL_TOGGLE_BUTTON_CLASS,
  RIGHT_PANEL_TOGGLE_ICON_NAME,
  RIGHT_PANEL_TOGGLE_SHORTCUT_HINT_CLASS,
  resolveConversationCollapseControl,
} from "./panelToggleControlState";
import { SecondaryPanelHostLayoutContext } from "./SecondaryPanelHostLayoutContext";
import { MobilePanelTabPager } from "./MobilePanelTabPager";
import { SecondaryPanelTabStrip } from "./SecondaryPanelTabStrip";
import { ImageTabLightboxProvider } from "./ImageTabLightboxContext";
import { FilePreviewScrollPositionContext } from "./filePreviewScrollPositionContext";
import type {
  SecondaryPanelPaneRenderContext,
  SecondaryPanelRenderableTab,
  SecondaryPanelTabReorderHandler,
} from "./secondaryPanelTab";
import { useSecondaryPanelResize } from "./useSecondaryPanelResize";
import { threadSecondaryPanelResizingAtom } from "./threadSecondaryPanelAtoms";
import {
  CHROME_ROW_CLASS,
  getBbDesktopInfo,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS,
  MACOS_TITLE_BAR_COLLAPSED_SIDEBAR_RESERVE_CLASS,
  MACOS_TITLE_BAR_BAND_CLASS,
  MACOS_TITLE_BAR_CONTROL_AXIS_CLASS,
  MACOS_TITLE_BAR_CONTROL_SIZE_CLASS,
  MACOS_TITLE_BAR_TRAILING_TOGGLE_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldReserveMacosTrafficLights,
  shouldUseMacosDesktopChrome,
} from "@/lib/bb-desktop";
import { useDesktopWindowState } from "@/hooks/useDesktopWindowState";
import { TitleBarScrollFade } from "@/components/ui/title-bar-scroll-fade";
import {
  useIsSidebarFramed,
  useOptionalIsSidebarShowing,
  useSidebarKeepsCollapsedRail,
} from "@/components/ui/sidebar.js";
import { IframeDragGuardOverlay } from "@/lib/iframe-drag-guard";
import { useRememberSurfaceProvider } from "@/lib/plugin-surface-providers";
import { getActiveComposer } from "@/lib/active-composer";
import type {
  FixedPanelViewTab,
  SecondaryFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import type { AppShortcutPresentation } from "@/lib/app-keybindings";
import { TabPill } from "@/components/ui/tab-pill";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";
import type { SplitSide } from "@/lib/split-layout";
import { PaneArrangementButton } from "@/views/thread-detail/PaneMaximizeButton";
import {
  SidebarSplitContainer,
  type SidebarSplitPaneRenderArgs,
  type SidebarSplitTabDescriptor,
} from "./SidebarSplitContainer";
import { SIDEBAR_FIXED_INFO_TAB_ID } from "./sidebarSplitLayout";
export type {
  SecondaryPanelPaneRenderContext,
  SecondaryPanelRenderableTab,
} from "./secondaryPanelTab";

const SECONDARY_RESIZABLE_PANEL_STYLE: CSSProperties = {
  overflow: "clip",
  pointerEvents: "auto",
};
const SECONDARY_PANEL_CHROME_ICON_BUTTON_CLASS = `${COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS} shrink-0 ${CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS}`;
type FilePreviewScrollPositions = Map<string, { scrollTop: number }>;
const scopedFilePreviewScrollPositions = new Map<
  string,
  FilePreviewScrollPositions
>();

function getScopedFilePreviewScrollPositions(
  panelStateId: string,
): FilePreviewScrollPositions {
  const existing = scopedFilePreviewScrollPositions.get(panelStateId);
  if (existing !== undefined) return existing;
  const positions: FilePreviewScrollPositions = new Map();
  scopedFilePreviewScrollPositions.set(panelStateId, positions);
  return positions;
}

export function getSecondaryPanelChromeStackClassName(): string {
  return cn(
    "shrink-0 select-none",
    SECONDARY_PANEL_TOP_CHROME_BACKGROUND_CLASS,
  );
}

const FRAMED_PANEL_SURFACE_CLASS =
  "isolate bg-transparent before:pointer-events-none before:absolute before:inset-x-0 before:bottom-0 before:top-[calc(var(--bb-window-title-bar-height)+1px)] before:-z-10 before:rounded-tr-(--bb-frame-card-radius) before:bg-sidebar";

interface CollapsedPanelTrafficLightReserveArgs {
  isConversationCollapsed: boolean;
  isPanelInFrame: boolean;
  renderAsDrawer: boolean;
  isSidebarShowing: boolean | null;
  sidebarKeepsCollapsedRail: boolean;
  reserveMacosTrafficLights: boolean;
}

export function resolveCollapsedPanelTrafficLightReserveClassName({
  isConversationCollapsed,
  isPanelInFrame,
  renderAsDrawer,
  isSidebarShowing,
  sidebarKeepsCollapsedRail,
  reserveMacosTrafficLights,
}: CollapsedPanelTrafficLightReserveArgs): string | false {
  if (isPanelInFrame) {
    return (
      isConversationCollapsed &&
      isSidebarShowing === false &&
      MACOS_TITLE_BAR_COLLAPSED_SIDEBAR_RESERVE_CLASS
    );
  }
  if (!reserveMacosTrafficLights) return false;
  if (renderAsDrawer) return MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS;
  return (
    isConversationCollapsed &&
    isSidebarShowing === false &&
    !sidebarKeepsCollapsedRail &&
    MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS
  );
}

const HIDE_PANEL_LABEL = "Hide right panel";
const PANEL_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function isFocusableRestoreTarget(
  element: HTMLElement | null,
  excludedSubtree?: HTMLElement | null,
): element is HTMLElement {
  if (element === null || !element.isConnected) return false;
  if (excludedSubtree?.contains(element)) return false;
  return element.closest('[aria-hidden="true"], [inert]') === null;
}

function tryFocusElement(element: HTMLElement | null): boolean {
  if (element === null) return false;
  element.focus({ preventScroll: true });
  return element.ownerDocument.activeElement === element;
}

function focusFirstFocusableDescendant(
  container: HTMLElement | null,
  excludedSubtree?: HTMLElement | null,
): HTMLElement | null {
  if (container === null) return null;
  for (const candidate of container.querySelectorAll<HTMLElement>(
    PANEL_FOCUSABLE_SELECTOR,
  )) {
    if (!isFocusableRestoreTarget(candidate, excludedSubtree)) continue;
    if (tryFocusElement(candidate)) return candidate;
  }
  return null;
}

function restoreFocusOutsidePanel(
  panel: HTMLElement,
  lastOutsideFocus: HTMLElement | null,
): HTMLElement | null {
  const ownerDocument = panel.ownerDocument;
  if (
    isFocusableRestoreTarget(lastOutsideFocus, panel) &&
    tryFocusElement(lastOutsideFocus)
  ) {
    return lastOutsideFocus;
  }

  const activeComposer = getActiveComposer();
  const composerShell = activeComposer?.shell() ?? null;
  if (
    composerShell instanceof HTMLElement &&
    isFocusableRestoreTarget(composerShell, panel)
  ) {
    activeComposer?.handle(CORE_PLUGIN_ID)?.focus();
    const activeAfterComposerFocus = ownerDocument.activeElement;
    if (
      activeAfterComposerFocus instanceof HTMLElement &&
      isFocusableRestoreTarget(activeAfterComposerFocus, panel) &&
      activeAfterComposerFocus !== ownerDocument.body &&
      activeAfterComposerFocus !== ownerDocument.documentElement
    ) {
      return activeAfterComposerFocus;
    }
    const composerFocusable = focusFirstFocusableDescendant(
      composerShell,
      panel,
    );
    if (composerFocusable !== null) {
      return composerFocusable;
    }
  }

  const gridRoot = panel.closest(
    '[data-split-resize-grid-root], [data-panel-group], [data-testid="panel-group"]',
  );
  if (gridRoot !== null) {
    for (const candidatePanel of gridRoot.querySelectorAll<HTMLElement>(
      '[data-panel], [data-testid="panel"]',
    )) {
      if (candidatePanel.contains(panel) || panel.contains(candidatePanel)) {
        continue;
      }
      if (!isFocusableRestoreTarget(candidatePanel, panel)) continue;
      const mainFocusable = focusFirstFocusableDescendant(
        candidatePanel,
        panel,
      );
      if (mainFocusable !== null) {
        return mainFocusable;
      }
    }
  }

  const active = ownerDocument.activeElement;
  if (active instanceof HTMLElement && panel.contains(active)) {
    active.blur();
  }
  return null;
}

function restoreFocusInsidePanel(
  panel: HTMLElement,
  lastInsideFocus: HTMLElement | null,
): HTMLElement | null {
  if (
    lastInsideFocus !== null &&
    panel.contains(lastInsideFocus) &&
    isFocusableRestoreTarget(lastInsideFocus) &&
    tryFocusElement(lastInsideFocus)
  ) {
    return lastInsideFocus;
  }
  const firstFocusable = focusFirstFocusableDescendant(panel);
  if (firstFocusable !== null) {
    return firstFocusable;
  }
  if (isFocusableRestoreTarget(panel) && tryFocusElement(panel)) {
    return panel;
  }
  return null;
}

export interface SecondaryPanelFixedTab {
  ariaLabel: string;
  contentFillsRegion?: boolean;
  label: string;
  leadingVisual: ReactNode;
  onSelect: () => void;
  renderContent?: (pane: SecondaryPanelPaneRenderContext) => ReactNode;
  tab: FixedPanelViewTab;
  title: string;
}

export interface ThreadSecondaryPanelProps {
  activeTab: SecondaryFixedPanelTab | null;
  canNavigateTabs?: boolean;
  areFixedTabsReady?: boolean;
  environmentId?: string;
  tabs: readonly SecondaryPanelRenderableTab[];
  fixedTabs: readonly SecondaryPanelFixedTab[];
  onTabReorder: SecondaryPanelTabReorderHandler;
  renderBrowserDeck?: (
    activeBrowserTabId: string | null,
    pane: SecondaryPanelPaneRenderContext,
  ) => ReactNode;
  splitPanelStateId?: string;
  isOpen: boolean;
  showConversationCollapseControl?: boolean;
  showFullScreenShortcut?: boolean;
  showNewTabButton?: boolean;
  inlinePanelToggle?: "button" | "hidden";
  resizablePanelId?: string;
  onPanelFocus: () => void;
  onCollapse: () => void;
  onClose: () => void;
  onOpenNewTab: () => void;
  workspaceRootPath?: string | null;
  onOpenFileInEditor?: (path: string) => void;
  onOpenFilePreview?: (path: string) => void;
  onSelectionAddToChat?: (text: string) => void;
  isConversationCollapsed: boolean;
  onToggleConversationCollapse: () => void;
  renderAsDrawer: boolean;
  isAtWindowTop?: boolean;
}

function panelTabPluginId(
  tab: SecondaryPanelRenderableTab["tab"] | FixedPanelViewTab | undefined,
): string | null {
  switch (tab?.kind) {
    case "plugin-panel":
    case "plugin-page-fixed":
      return tab.pluginId;
    case "plugin-fixed":
      return tab.pluginId === CORE_PLUGIN_ID ? null : tab.pluginId;
    default:
      return null;
  }
}

export function ThreadSecondaryPanel({
  activeTab,
  canNavigateTabs = true,
  areFixedTabsReady = true,
  environmentId,
  tabs,
  fixedTabs,
  onTabReorder,
  renderBrowserDeck,
  splitPanelStateId,
  isOpen,
  showConversationCollapseControl = true,
  showFullScreenShortcut = false,
  showNewTabButton = true,
  inlinePanelToggle = "button",
  resizablePanelId = "thread-detail-secondary-panel",
  onPanelFocus,
  onCollapse,
  onClose,
  onOpenNewTab,
  workspaceRootPath,
  onOpenFileInEditor,
  onOpenFilePreview,
  onSelectionAddToChat,
  isConversationCollapsed,
  onToggleConversationCollapse,
  renderAsDrawer,
  isAtWindowTop = false,
}: ThreadSecondaryPanelProps) {
  const transitionsReady = usePanelCollapseTransitionsReadyContext();
  const newTabShortcut = useAppCommandShortcut("panel.newTab");
  const togglePanelShortcut = useAppCommandShortcut("panel.toggle");
  const boundFullScreenShortcut = useAppCommandShortcut(
    "panel.fullScreen.toggle",
  );
  const fullScreenShortcut = showFullScreenShortcut
    ? boundFullScreenShortcut
    : null;
  const visibleTabs = useMemo(
    () => tabs.filter((tab) => tab.isHidden !== true),
    [tabs],
  );
  const [instanceScrollPositions] = useState<FilePreviewScrollPositions>(
    () => new Map(),
  );
  const filePreviewScrollPositions =
    splitPanelStateId === undefined
      ? instanceScrollPositions
      : getScopedFilePreviewScrollPositions(splitPanelStateId);
  useLayoutEffect(() => {
    const openTabIds = new Set(tabs.map((tab) => tab.tab.id));
    for (const tabId of filePreviewScrollPositions.keys()) {
      if (!openTabIds.has(tabId)) filePreviewScrollPositions.delete(tabId);
    }
  }, [tabs, filePreviewScrollPositions]);
  const activeRenderableTab =
    tabs.find((tab) => tab.tab.id === activeTab?.id) ??
    (activeTab === null && fixedTabs.length === 0 ? visibleTabs[0] : undefined);
  const hasActiveRenderableTab = activeRenderableTab !== undefined;
  const conversationCollapseControl =
    renderAsDrawer || !showConversationCollapseControl
      ? null
      : resolveConversationCollapseControl({
          isConversationCollapsed,
          onToggleConversationCollapse,
        });
  const {
    handleSecondaryPanelResize,
    resizeHitTargetRef,
    persistedWidthPercent,
    secondaryPanelRef: panelRef,
    secondaryResizablePanelRef: resizablePanelRef,
  } = useSecondaryPanelResize({
    isSecondaryPanelOpen: isOpen,
    panelId: resizablePanelId,
    renderAsDrawer,
  });
  const hasPanelExpandedRef = useRef(false);
  useLayoutEffect(() => {
    hasPanelExpandedRef.current = false;
  }, [splitPanelStateId]);
  const handlePanelResize = useCallback(
    (size: number) => {
      if (size > 0) {
        hasPanelExpandedRef.current = true;
      }
      handleSecondaryPanelResize(size);
    },
    [handleSecondaryPanelResize],
  );
  const minimumSize = useSecondaryPanelMinimum();
  const hostLayout = useContext(SecondaryPanelHostLayoutContext);
  const handlePanelCollapse = useCallback(() => {
    if (!isOpen || hostLayout?.isSuppressed) {
      return;
    }
    if (!hasPanelExpandedRef.current) {
      return;
    }
    hasPanelExpandedRef.current = false;
    onCollapse();
  }, [hostLayout?.isSuppressed, isOpen, onCollapse]);
  const isLayoutOpen =
    (hostLayout?.isOpen ?? isOpen) && !hostLayout?.isSuppressed;
  const isAwaitingActiveFixedTab =
    !areFixedTabsReady &&
    activeTab !== null &&
    !hasActiveRenderableTab &&
    !fixedTabs.some((fixedTab) => fixedTab.tab.id === activeTab.id);
  const activeFixedTab =
    fixedTabs.find((fixedTab) => fixedTab.tab.id === activeTab?.id) ??
    (!hasActiveRenderableTab && !isAwaitingActiveFixedTab
      ? fixedTabs[0]
      : undefined);
  useRememberSurfaceProvider(
    "thread-panel-tab",
    isOpen
      ? panelTabPluginId(activeRenderableTab?.tab ?? activeFixedTab?.tab)
      : null,
  );
  const holdsPanelContent = isAwaitingActiveFixedTab;
  const isSecondaryPanelResizing = useAtomValue(
    threadSecondaryPanelResizingAtom,
  );
  const [desktopInfo] = useState(getBbDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);
  const desktopWindowState = useDesktopWindowState();
  const isSidebarShowing = useOptionalIsSidebarShowing();
  const isFramed = useIsSidebarFramed();
  const isPanelInFrame = isFramed && isAtWindowTop && !renderAsDrawer;
  const sidebarKeepsCollapsedRail = useSidebarKeepsCollapsedRail();
  const collapsedPanelTrafficLightReserveClassName =
    resolveCollapsedPanelTrafficLightReserveClassName({
      isConversationCollapsed,
      isPanelInFrame,
      renderAsDrawer,
      isSidebarShowing,
      sidebarKeepsCollapsedRail,
      reserveMacosTrafficLights: shouldReserveMacosTrafficLights({
        desktopInfo,
        windowState: desktopWindowState,
      }),
    });
  const handlePanelFocusCapture = (event: FocusEvent<HTMLElement>) => {
    const previousTarget = event.relatedTarget;
    if (
      previousTarget instanceof Node &&
      event.currentTarget.contains(previousTarget)
    ) {
      return;
    }
    onPanelFocus();
  };

  const lastInsideFocusRef = useRef<HTMLElement | null>(null);
  const lastOutsideFocusRef = useRef<HTMLElement | null>(null);
  const wasFocusInsidePanelRef = useRef(false);
  const shouldRestorePanelFocusRef = useRef(false);
  const restoredOutsideFocusRef = useRef<HTMLElement | null>(null);
  const prevIsOpenRef = useRef(isOpen);
  const prevSplitPanelStateIdRef = useRef(splitPanelStateId);

  useEffect(() => {
    if (renderAsDrawer) {
      wasFocusInsidePanelRef.current = false;
      shouldRestorePanelFocusRef.current = false;
      restoredOutsideFocusRef.current = null;
      return;
    }
    const panel = panelRef.current;
    if (panel === null) return;
    const ownerDocument = panel.ownerDocument;
    const active = ownerDocument.activeElement;
    if (active instanceof HTMLElement) {
      if (panel.contains(active)) {
        wasFocusInsidePanelRef.current = true;
        lastInsideFocusRef.current = active;
      } else if (
        active !== ownerDocument.body &&
        active !== ownerDocument.documentElement
      ) {
        lastOutsideFocusRef.current = active;
      }
    }

    const handleFocusIn = (event: globalThis.FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const currentPanel = panelRef.current;
      if (currentPanel === null) return;
      if (currentPanel.contains(target)) {
        wasFocusInsidePanelRef.current = true;
        lastInsideFocusRef.current = target;
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;
        if (
          event.relatedTarget instanceof HTMLElement &&
          !currentPanel.contains(event.relatedTarget) &&
          event.relatedTarget !== ownerDocument.body &&
          event.relatedTarget !== ownerDocument.documentElement
        ) {
          lastOutsideFocusRef.current = event.relatedTarget;
        }
        return;
      }
      wasFocusInsidePanelRef.current = false;
      if (
        target !== ownerDocument.body &&
        target !== ownerDocument.documentElement
      ) {
        lastOutsideFocusRef.current = target;
      }
      if (
        restoredOutsideFocusRef.current !== null &&
        target !== restoredOutsideFocusRef.current
      ) {
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      const currentPanel = panelRef.current;
      if (currentPanel === null || currentPanel.contains(target)) return;
      wasFocusInsidePanelRef.current = false;
      if (
        restoredOutsideFocusRef.current !== null &&
        !restoredOutsideFocusRef.current.contains(target)
      ) {
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;
      }
    };

    ownerDocument.addEventListener("focusin", handleFocusIn, true);
    ownerDocument.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      ownerDocument.removeEventListener("focusin", handleFocusIn, true);
      ownerDocument.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [panelRef, renderAsDrawer]);

  useLayoutEffect(() => {
    if (prevSplitPanelStateIdRef.current !== splitPanelStateId) {
      prevSplitPanelStateIdRef.current = splitPanelStateId;
      prevIsOpenRef.current = isOpen;
      shouldRestorePanelFocusRef.current = false;
      restoredOutsideFocusRef.current = null;
      lastInsideFocusRef.current = null;
      return;
    }

    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;
    if (renderAsDrawer || wasOpen === isOpen) {
      return;
    }

    const panel = panelRef.current;
    if (panel === null) {
      return;
    }
    const ownerDocument = panel.ownerDocument;

    if (wasOpen && !isOpen) {
      const activeElement = ownerDocument.activeElement;
      const focusWasInside =
        panel.contains(activeElement) ||
        (wasFocusInsidePanelRef.current &&
          (activeElement === null ||
            activeElement === ownerDocument.body ||
            activeElement === ownerDocument.documentElement));
      if (!focusWasInside) {
        shouldRestorePanelFocusRef.current = false;
        restoredOutsideFocusRef.current = null;
        return;
      }
      wasFocusInsidePanelRef.current = false;
      shouldRestorePanelFocusRef.current = true;
      restoredOutsideFocusRef.current = restoreFocusOutsidePanel(
        panel,
        lastOutsideFocusRef.current,
      );
      return;
    }

    if (!wasOpen && isOpen && shouldRestorePanelFocusRef.current) {
      shouldRestorePanelFocusRef.current = false;
      restoredOutsideFocusRef.current = null;
      const restored = restoreFocusInsidePanel(
        panel,
        lastInsideFocusRef.current,
      );
      if (restored !== null) {
        wasFocusInsidePanelRef.current = true;
        lastInsideFocusRef.current = restored;
      }
    }
  }, [isOpen, panelRef, renderAsDrawer, splitPanelStateId]);

  interface PanelSurfaceArgs {
    activeSurfaceFixedTab: SecondaryPanelFixedTab | undefined;
    activeSurfaceTabId: string | null;
    surfaceTabs: readonly SecondaryPanelRenderableTab[];
    fixedSurfaceTabs: readonly SecondaryPanelFixedTab[];
    isFocused: boolean;
    isFullScreen?: boolean;
    onBeginTabDrag?: (
      tabId: string,
      event: ReactPointerEvent<HTMLElement>,
    ) => void;
    onMoveActiveTabToSide?: (side: SplitSide) => void;
    onRemoveSplit?: () => void;
    onToggleFullScreen?: () => void;
    onFocusPane: () => void;
    onSurfaceTabReorder: SecondaryPanelTabReorderHandler;
    paneId: string | null;
    reserveLeadingChrome: boolean;
    reserveNewTabControl: boolean;
    showNewTabControl: boolean;
    showOuterControls: boolean;
    usesPaneArrangementControl: boolean;
    usesWindowChrome: boolean;
  }

  interface PanelTabGroupArgs {
    activeSurfaceFixedTab: SecondaryPanelFixedTab | undefined;
    activeSurfaceTabId: string | null;
    surfaceTabs: readonly SecondaryPanelRenderableTab[];
    fixedSurfaceTabs: readonly SecondaryPanelFixedTab[];
    onBeginTabDrag?: (
      tabId: string,
      event: ReactPointerEvent<HTMLElement>,
    ) => void;
    newTabAriaLabel: string;
    onSurfaceTabReorder: SecondaryPanelTabReorderHandler;
    reserveNewTabButton: boolean;
    showNewTabButton: boolean;
  }

  const renderHidePanelButton = () => (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn(
        RIGHT_PANEL_TOGGLE_BUTTON_CLASS,
        "relative shrink-0",
        usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
        isPanelInFrame && MACOS_TITLE_BAR_TRAILING_TOGGLE_CLASS,
      )}
      onClick={onClose}
      aria-label={
        togglePanelShortcut
          ? `${HIDE_PANEL_LABEL} (${togglePanelShortcut.label})`
          : HIDE_PANEL_LABEL
      }
      aria-keyshortcuts={togglePanelShortcut?.ariaKeyshortcuts}
    >
      <Icon name={RIGHT_PANEL_TOGGLE_ICON_NAME} />
      <AppCommandShortcutHint
        shortcut={togglePanelShortcut}
        className={RIGHT_PANEL_TOGGLE_SHORTCUT_HINT_CLASS}
      />
    </Button>
  );

  const renderRemoveSplitButton = (onRemoveSplit?: () => void) =>
    onRemoveSplit ? (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(
          renderAsDrawer
            ? PANEL_TAB_CONTROL_CLASS
            : HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
          CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
          "shrink-0",
          usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
        )}
        aria-label="Remove split"
        onClick={onRemoveSplit}
      >
        <Icon name="CloseThreadPane" />
      </Button>
    ) : null;

  const renderConversationCollapseButton = ({
    isFullScreen,
    onMoveActiveTabToSide,
    onToggleFullScreen,
    usesPaneArrangementControl,
  }: {
    isFullScreen?: boolean;
    onMoveActiveTabToSide?: (side: SplitSide) => void;
    onToggleFullScreen?: () => void;
    usesPaneArrangementControl: boolean;
  }) => {
    if (usesPaneArrangementControl) {
      if (onToggleFullScreen === undefined) return null;
      return (
        <PaneArrangementButton
          className={cn(
            renderAsDrawer ? PANEL_TAB_CONTROL_CLASS : "shrink-0",
            usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
          )}
          isFullScreen={isFullScreen ?? false}
          onMoveToSide={onMoveActiveTabToSide}
          onToggleFullScreen={onToggleFullScreen}
          shortcut={fullScreenShortcut ?? undefined}
        />
      );
    }
    if (conversationCollapseControl === null) return null;
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(
              renderAsDrawer
                ? PANEL_TAB_CONTROL_CLASS
                : HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
              "shrink-0",
              usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
            )}
            onClick={conversationCollapseControl.onClick}
            aria-label={
              fullScreenShortcut
                ? `${conversationCollapseControl.label} (${fullScreenShortcut.label})`
                : conversationCollapseControl.label
            }
            aria-keyshortcuts={fullScreenShortcut?.ariaKeyshortcuts}
            aria-pressed={conversationCollapseControl.isFullScreen}
          >
            <Icon name={conversationCollapseControl.iconName} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <span>{conversationCollapseControl.label}</span>
          {fullScreenShortcut ? ` (${fullScreenShortcut.label})` : ""}
        </TooltipContent>
      </Tooltip>
    );
  };

  const renderPanelTabGroup = ({
    activeSurfaceFixedTab,
    activeSurfaceTabId,
    surfaceTabs,
    fixedSurfaceTabs,
    newTabAriaLabel,
    onBeginTabDrag,
    onSurfaceTabReorder,
    reserveNewTabButton,
    showNewTabButton: showGroupNewTabButton,
  }: PanelTabGroupArgs) => {
    const activeSurfaceTab = surfaceTabs.find(
      (tab) => tab.tab.id === activeSurfaceTabId,
    );
    const visibleSurfaceTabs = surfaceTabs.filter(
      (tab) => tab.isHidden !== true,
    );
    const hasActiveSurfaceTab = activeSurfaceTab !== undefined;
    const newTabControl = showGroupNewTabButton ? (
      <NewTabButton
        ariaLabel={newTabAriaLabel}
        onOpenNewTab={onOpenNewTab}
        shortcut={newTabShortcut}
        usesDesktopChrome={usesDesktopChrome}
        compact={renderAsDrawer}
      />
    ) : reserveNewTabButton ? (
      <div
        aria-hidden
        data-new-tab-control-reserved=""
        className={cn(
          renderAsDrawer
            ? PANEL_TAB_CONTROL_CLASS
            : SECONDARY_PANEL_CHROME_ICON_BUTTON_CLASS,
          usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
        )}
      />
    ) : null;

    if (renderAsDrawer) {
      return (
        <MobilePanelTabPager
          activeTabId={
            activeSurfaceTabId ?? activeSurfaceFixedTab?.tab.id ?? null
          }
          fixedTabs={fixedSurfaceTabs.map((tab) => ({
            id: tab.tab.id,
            label: tab.label,
            ariaLabel: tab.ariaLabel,
            leadingVisual: tab.leadingVisual,
            onSelect: tab.onSelect,
          }))}
          tabs={visibleSurfaceTabs.map((tab) => ({
            id: tab.tab.id,
            label: tab.label,
            ariaLabel: tab.label,
            leadingVisual: tab.leadingVisual,
            onSelect: tab.onSelect,
            onClose: tab.isPinned ? null : tab.onClose,
          }))}
          newTabControl={newTabControl}
        />
      );
    }

    return (
      <>
        {fixedSurfaceTabs.map((fixedTab) => (
          <PinnedIconTab
            key={fixedTab.tab.id}
            ariaLabel={fixedTab.ariaLabel}
            isActive={
              activeSurfaceFixedTab?.tab.id === fixedTab.tab.id &&
              !hasActiveSurfaceTab
            }
            label={fixedTab.label}
            leadingVisual={fixedTab.leadingVisual}
            onClick={fixedTab.onSelect}
            onPointerDown={
              onBeginTabDrag
                ? (event) => onBeginTabDrag(fixedTab.tab.id, event)
                : undefined
            }
            title={fixedTab.title}
            usesDesktopChrome={usesDesktopChrome}
          />
        ))}
        {visibleSurfaceTabs.length > 0 ? (
          <SecondaryPanelTabStrip
            activeTabId={activeSurfaceTabId}
            tabs={visibleSurfaceTabs}
            onBeginTabDrag={onBeginTabDrag}
            onReorderTab={onSurfaceTabReorder}
            usesDesktopChrome={usesDesktopChrome}
            isPanelOpen={isOpen}
          />
        ) : null}
        {newTabControl}
      </>
    );
  };

  const renderPanelSurface = ({
    activeSurfaceFixedTab,
    activeSurfaceTabId,
    surfaceTabs,
    fixedSurfaceTabs,
    isFocused,
    isFullScreen,
    onBeginTabDrag,
    onFocusPane,
    onMoveActiveTabToSide,
    onRemoveSplit,
    onToggleFullScreen,
    onSurfaceTabReorder,
    paneId,
    reserveLeadingChrome,
    reserveNewTabControl,
    showNewTabControl,
    showOuterControls,
    usesPaneArrangementControl,
    usesWindowChrome,
  }: PanelSurfaceArgs) => {
    const activeSurfaceTab =
      surfaceTabs.find((tab) => tab.tab.id === activeSurfaceTabId) ?? null;
    const activeSurfaceModel = activeSurfaceTab?.tab ?? null;
    const hasActiveSurfaceTab = activeSurfaceTab !== null;
    const paneRenderContext = { isFocused, onFocusPane };
    const isBrowserSurfaceActive = activeSurfaceModel?.kind === "browser";
    const browserSurface =
      renderBrowserDeck === undefined ||
      (paneId !== null && !isBrowserSurfaceActive)
        ? null
        : renderBrowserDeck(
            isBrowserSurfaceActive ? activeSurfaceModel.id : null,
            paneRenderContext,
          );
    const surfaceContent =
      activeSurfaceTab === null || isBrowserSurfaceActive || holdsPanelContent
        ? null
        : activeSurfaceTab.renderContent(paneRenderContext);
    const surfaceContentFillsRegion =
      activeSurfaceTab?.contentFillsRegion === true;
    const filePreviewScrollPosition =
      activeSurfaceModel === null || isBrowserSurfaceActive
        ? null
        : (filePreviewScrollPositions.get(activeSurfaceModel.id) ?? {
            scrollTop: 0,
          });
    if (activeSurfaceModel !== null && filePreviewScrollPosition !== null) {
      filePreviewScrollPositions.set(
        activeSurfaceModel.id,
        filePreviewScrollPosition,
      );
    }
    const fixedSurfaceContent =
      activeSurfaceFixedTab?.renderContent?.(paneRenderContext);
    const fixedSurfaceContentFillsRegion =
      activeSurfaceFixedTab?.contentFillsRegion === true;
    const isSurfaceTerminalActive =
      activeSurfaceModel?.kind === "terminal" && hasActiveSurfaceTab;

    return (
      <ImageTabLightboxProvider
        activeTabId={activeSurfaceTabId}
        tabs={surfaceTabs}
      >
        <div
          className={cn(
            getSecondaryPanelChromeStackClassName(),
            isPanelInFrame && "bg-transparent",
          )}
        >
          <div
            data-testid="thread-secondary-panel-top-chrome"
            className={cn(
              CHROME_ROW_CLASS,
              "min-w-0 justify-between gap-2",
              renderAsDrawer ? "pl-2 pr-4" : "px-(--bb-panel-chrome-padding)",
              usesDesktopChrome && usesWindowChrome && MACOS_WINDOW_DRAG_CLASS,
              usesDesktopChrome &&
                usesWindowChrome && [
                  MACOS_CHROME_CONTROL_AXIS_CLASS,
                  MACOS_TITLE_BAR_CONTROL_SIZE_CLASS,
                ],
              isPanelInFrame &&
                usesWindowChrome && [
                  MACOS_TITLE_BAR_BAND_CLASS,
                  MACOS_TITLE_BAR_CONTROL_AXIS_CLASS,
                ],
            )}
          >
            <div
              className={cn(
                "flex min-w-0 flex-1 items-center gap-1",
                renderAsDrawer && "gap-0",
                "transition-[padding]",
                getPanelCollapseTransitionClass(transitionsReady),
                reserveLeadingChrome &&
                  collapsedPanelTrafficLightReserveClassName,
              )}
              data-sidebar-split-tab-group={paneId ?? undefined}
              role="toolbar"
              aria-label="Right panel views"
            >
              {renderPanelTabGroup({
                activeSurfaceFixedTab,
                activeSurfaceTabId,
                surfaceTabs,
                fixedSurfaceTabs,
                newTabAriaLabel:
                  onRemoveSplit === undefined
                    ? "Open new tab"
                    : "Open new tab in this pane",
                onBeginTabDrag,
                onSurfaceTabReorder,
                reserveNewTabButton: reserveNewTabControl,
                showNewTabButton: showNewTabControl,
              })}
            </div>
            {showOuterControls ||
            onRemoveSplit ||
            usesPaneArrangementControl ? (
              <div
                className={cn(
                  "flex min-w-0 shrink-0 items-center gap-1",
                  renderAsDrawer && "gap-0",
                )}
                onPointerDown={(event) => event.stopPropagation()}
              >
                {usesPaneArrangementControl || showOuterControls
                  ? renderConversationCollapseButton({
                      isFullScreen,
                      onMoveActiveTabToSide,
                      onToggleFullScreen,
                      usesPaneArrangementControl,
                    })
                  : null}
                {renderRemoveSplitButton(onRemoveSplit)}
                {showOuterControls &&
                (renderAsDrawer || inlinePanelToggle === "button")
                  ? renderHidePanelButton()
                  : null}
              </div>
            ) : null}
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-sidebar">
          <TabVisibleContext.Provider value={isLayoutOpen}>
            {isPanelInFrame && usesWindowChrome ? (
              <TitleBarScrollFade tone="sidebar" />
            ) : null}
            {browserSurface}
            {isBrowserSurfaceActive ? null : holdsPanelContent ? (
              <SecondaryPanelContentSkeleton />
            ) : hasActiveSurfaceTab ? (
              <div
                className={
                  isSurfaceTerminalActive || surfaceContentFillsRegion
                    ? "min-h-0 flex-1 overflow-hidden"
                    : cn(PANEL_SCROLL_SLOT_CLASS, "pb-3")
                }
                data-file-preview-scroll-container={
                  isSurfaceTerminalActive || surfaceContentFillsRegion
                    ? undefined
                    : ""
                }
              >
                <FilePreviewScrollPositionContext.Provider
                  value={filePreviewScrollPosition}
                >
                  {surfaceContent ?? (
                    <EmptyStatePanel className="mx-4 rounded-lg">
                      No file preview content provided.
                    </EmptyStatePanel>
                  )}
                </FilePreviewScrollPositionContext.Provider>
              </div>
            ) : activeSurfaceFixedTab !== undefined &&
              fixedSurfaceContent !== undefined ? (
              <div
                className={
                  fixedSurfaceContentFillsRegion
                    ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                    : cn(PANEL_SCROLL_SLOT_CLASS, "p-4 pb-3")
                }
              >
                {fixedSurfaceContent}
              </div>
            ) : isLayoutOpen ? (
              <EmptyStatePanel className="m-4 rounded-lg">
                This panel view is unavailable.
              </EmptyStatePanel>
            ) : null}
          </TabVisibleContext.Provider>
        </div>
      </ImageTabLightboxProvider>
    );
  };

  const shouldEnableSidebarSplits =
    !renderAsDrawer && splitPanelStateId !== undefined;
  const splitTabs = shouldEnableSidebarSplits
    ? ([
        ...fixedTabs.map((fixedTab) => ({
          id: fixedTab.tab.id,
          label: fixedTab.label,
          restoresPlacementAfterRemoval: true,
        })),
        ...visibleTabs.map((tab) => ({
          id: tab.tab.id,
          label: tab.label,
          restoresPlacementAfterRemoval: tab.tab.kind !== "new-tab",
        })),
      ] satisfies SidebarSplitTabDescriptor[])
    : [];
  const globalActiveTabId =
    activeRenderableTab?.tab.id ??
    activeFixedTab?.tab.id ??
    fixedTabs[0]?.tab.id ??
    SIDEBAR_FIXED_INFO_TAB_ID;
  const resolveSplitPaneTabs = (pane: SidebarSplitPaneRenderArgs) =>
    pane.group.tabIds
      .map((tabId) => tabs.find((tab) => tab.tab.id === tabId))
      .filter((tab): tab is SecondaryPanelRenderableTab => tab !== undefined)
      .map((tab) => ({
        ...tab,
        onSelect: () => pane.onSelectTab(tab.tab.id),
      }));
  const panelSurface = shouldEnableSidebarSplits ? (
    <SidebarSplitContainer
      key={splitPanelStateId}
      activeTabId={globalActiveTabId}
      canNavigateTabs={canNavigateTabs && isLayoutOpen}
      fixedTabIds={fixedTabs.map((tab) => tab.tab.id)}
      hasNewTabButton={showNewTabButton}
      isTabListReady={areFixedTabsReady}
      onTabNavigated={(paneId, isNewTabButton) => {
        window.requestAnimationFrame(() => {
          const control = isNewTabButton
            ? "button[data-panel-new-tab]"
            : 'button[aria-pressed="true"]';
          panelRef.current
            ?.querySelector<HTMLElement>(
              `[data-sidebar-split-tab-group="${CSS.escape(paneId)}"] ${control}`,
            )
            ?.focus({ preventScroll: true });
        });
      }}
      isFullScreen={isConversationCollapsed}
      onActivateTab={(tabId) => {
        const fixedTab = fixedTabs.find(
          (candidate) => candidate.tab.id === tabId,
        );
        if (fixedTab !== undefined) fixedTab.onSelect();
        else tabs.find((tab) => tab.tab.id === tabId)?.onSelect();
      }}
      onGlobalTabReorder={onTabReorder}
      onToggleFullScreen={onToggleConversationCollapse}
      panelStateId={splitPanelStateId}
      tabs={splitTabs}
      renderPane={(pane: SidebarSplitPaneRenderArgs) => {
        const activePaneTabId = pane.group.activeTabId;
        const isSplitPane = pane.onRemoveSplit !== undefined;
        const paneTabs = resolveSplitPaneTabs(pane);
        const paneFixedTabs = fixedTabs
          .filter((fixedTab) => pane.group.tabIds.includes(fixedTab.tab.id))
          .map((fixedTab) => ({
            ...fixedTab,
            onSelect: () => pane.onSelectTab(fixedTab.tab.id),
          }));
        const activePaneFixedTab = paneFixedTabs.find(
          (fixedTab) => fixedTab.tab.id === activePaneTabId,
        );
        return renderPanelSurface({
          activeSurfaceFixedTab: activePaneFixedTab,
          activeSurfaceTabId: activePaneTabId,
          surfaceTabs: paneTabs,
          fixedSurfaceTabs: paneFixedTabs,
          isFocused: pane.isFocused,
          isFullScreen: pane.isMaximized,
          onBeginTabDrag: pane.onBeginTabDrag,
          onFocusPane: pane.onFocusPane,
          onMoveActiveTabToSide: pane.onMoveActiveTabToSide,
          onRemoveSplit: pane.onRemoveSplit,
          onToggleFullScreen: pane.onToggleMaximize,
          onSurfaceTabReorder: pane.onReorderTab,
          paneId: pane.paneId,
          reserveLeadingChrome: pane.isTopRow && pane.isLeftEdge,
          reserveNewTabControl:
            isSplitPane && !pane.isFocused && showNewTabButton,
          showNewTabControl:
            (!isSplitPane || pane.isFocused) && showNewTabButton,
          showOuterControls: pane.showOuterControls,
          usesPaneArrangementControl: true,
          usesWindowChrome: pane.isTopRow,
        });
      }}
    />
  ) : (
    renderPanelSurface({
      activeSurfaceFixedTab: activeFixedTab,
      activeSurfaceTabId: activeRenderableTab?.tab.id ?? activeTab?.id ?? null,
      surfaceTabs: tabs,
      fixedSurfaceTabs: fixedTabs,
      isFocused: true,
      onFocusPane: onPanelFocus,
      onSurfaceTabReorder: onTabReorder,
      paneId: null,
      reserveLeadingChrome: true,
      reserveNewTabControl: false,
      showNewTabControl: showNewTabButton,
      showOuterControls: true,
      usesPaneArrangementControl: false,
      usesWindowChrome: true,
    })
  );

  const asideMarkup = (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-hidden={!isOpen}
      inert={!isOpen}
      onFocusCapture={handlePanelFocusCapture}
      data-surface-tone="sidebar"
      style={
        !renderAsDrawer && !isSecondaryPanelResizing
          ? {
              width: isConversationCollapsed
                ? "100%"
                : `var(--secondary-swipe-width, ${persistedWidthPercent}cqw)`,
            }
          : undefined
      }
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden bg-sidebar outline-none",
        renderAsDrawer && "min-w-0 flex-1",
        isPanelInFrame && FRAMED_PANEL_SURFACE_CLASS,
        !renderAsDrawer && [
          "absolute inset-y-0 left-0",
          hostLayout === null &&
            !isConversationCollapsed &&
            (isPanelInFrame
              ? "border-l border-border"
              : "border-l border-border-seam"),
          isSecondaryPanelResizing && "right-0",
          !isOpen && "pointer-events-none",
        ],
      )}
    >
      {panelSurface}
      <IframeDragGuardOverlay
        active={isSecondaryPanelResizing}
        cursor="col-resize"
      />
    </aside>
  );

  if (renderAsDrawer) {
    return asideMarkup;
  }

  return (
    <>
      <SecondaryPanelResizeHandle
        isOpen={isOpen}
        isConversationCollapsed={isConversationCollapsed}
        matchesSplitDividers={hostLayout !== null}
        hitTargetRef={resizeHitTargetRef}
      />
      <Panel
        ref={resizablePanelRef}
        id={resizablePanelId}
        collapsible
        collapsedSize={0}
        defaultSize={
          isLayoutOpen
            ? isConversationCollapsed
              ? CONVERSATION_COLLAPSED_PANEL_SIZE_PERCENT
              : persistedWidthPercent
            : 0
        }
        minSize={(1 - minimumSize.max) * 100}
        maxSize={isConversationCollapsed ? 100 : (1 - minimumSize.min) * 100}
        onCollapse={handlePanelCollapse}
        onResize={handlePanelResize}
        order={2}
        style={SECONDARY_RESIZABLE_PANEL_STYLE}
        className={cn(
          "relative min-w-0 transition-[flex-grow,flex-basis]",
          getPanelCollapseTransitionClass(transitionsReady),
        )}
      >
        {asideMarkup}
      </Panel>
    </>
  );
}

interface NewTabButtonProps {
  compact: boolean;
  ariaLabel: string;
  onOpenNewTab: () => void;
  shortcut: AppShortcutPresentation | null;
  usesDesktopChrome: boolean;
}

interface PinnedIconTabProps {
  ariaLabel: string;
  ariaKeyshortcuts?: string;
  isActive: boolean;
  label: string;
  leadingVisual: ReactNode;
  onClick: () => void;
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
  title: string;
  usesDesktopChrome: boolean;
}

function PinnedIconTab({
  ariaLabel,
  ariaKeyshortcuts,
  isActive,
  label,
  leadingVisual,
  onClick,
  onPointerDown,
  title,
  usesDesktopChrome,
}: PinnedIconTabProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          data-testid={label === "Info" ? "thread-info-tab" : undefined}
          className={cn(
            "shrink-0",
            usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
          )}
          onPointerDown={onPointerDown}
        >
          <TabPill
            label={label}
            ariaLabel={ariaLabel}
            ariaKeyshortcuts={ariaKeyshortcuts}
            iconOnly
            leadingVisual={leadingVisual}
            title={title}
            isActive={isActive}
            onSelect={onClick}
            closeAction={null}
          />
        </div>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
}

function NewTabButton({
  compact,
  ariaLabel,
  onOpenNewTab,
  shortcut,
  usesDesktopChrome,
}: NewTabButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn(
        compact
          ? PANEL_TAB_CONTROL_CLASS
          : SECONDARY_PANEL_CHROME_ICON_BUTTON_CLASS,
        "text-muted-foreground/70 hover:text-foreground focus:ring-1 focus:ring-ring",
        usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
      )}
      onClick={onOpenNewTab}
      data-panel-new-tab=""
      aria-label={shortcut ? `${ariaLabel} (${shortcut.label})` : ariaLabel}
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
    >
      <Icon name="Plus" />
    </Button>
  );
}

interface SecondaryPanelResizeHandleProps {
  isOpen: boolean;
  isConversationCollapsed: boolean;
  matchesSplitDividers: boolean;
  hitTargetRef: RefObject<HTMLSpanElement | null>;
}

function SecondaryPanelResizeHandle({
  isOpen,
  isConversationCollapsed,
  matchesSplitDividers,
  hitTargetRef,
}: SecondaryPanelResizeHandleProps) {
  const transitionsReady = usePanelCollapseTransitionsReadyContext();
  const isResizing = useAtomValue(threadSecondaryPanelResizingAtom);
  const dividerClass = useIsSidebarFramed() ? "bg-border" : "bg-border-seam";
  return (
    <PanelResizeHandle
      id="thread-detail-secondary-panel-handle"
      disabled={!isOpen || isConversationCollapsed}
      data-panel-resize-snap-handle=""
      hitAreaMargins={{ coarse: 0, fine: 0 }}
      tabIndex={-1}
      className={cn(
        "group relative shrink-0 overflow-visible transition-[width,opacity,background-color]",
        PANEL_RESIZE_HANDLE_LAYER_CLASS,
        getPanelCollapseTransitionClass(transitionsReady),
        isConversationCollapsed ? "cursor-default" : "cursor-col-resize",
        matchesSplitDividers
          ? [
              dividerClass,
              "hover:bg-ring/40",
              isOpen && !isConversationCollapsed
                ? "w-px opacity-100"
                : "pointer-events-none w-0 opacity-0",
              isResizing && "bg-ring/40",
            ]
          : [
              "bg-transparent",
              isOpen && !isConversationCollapsed
                ? "w-0 opacity-100"
                : "pointer-events-none w-0 opacity-0",
              isResizing && "bg-accent/20",
            ],
      )}
      aria-label="Resize thread and right panel"
    >
      <span
        aria-hidden
        ref={hitTargetRef}
        data-panel-resize-hit-target=""
        className={PANEL_RESIZE_HIT_TARGET_CLASS}
      />
      {matchesSplitDividers ? null : (
        <span
          className={cn(
            "pointer-events-none absolute inset-y-0 left-full z-10 w-px transition-colors",
            isResizing
              ? "bg-accent-foreground/50"
              : [dividerClass, "group-hover:bg-accent-foreground/35"],
          )}
        />
      )}
    </PanelResizeHandle>
  );
}
