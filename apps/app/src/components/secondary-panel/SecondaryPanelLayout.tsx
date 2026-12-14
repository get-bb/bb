import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Key,
  type ReactNode,
} from "react";
import { useAtomValue } from "jotai";
import {
  Panel,
  PanelGroup,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { useResponsiveDrawerRealization } from "@bb/shared-ui/responsive-overlay";
import { cn } from "@bb/shared-ui/lib/utils";
import { CompactSecondaryPanelShelf } from "./CompactSecondaryPanelShelf";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import { useBookFoldPanelRegistration, usePageLayout } from "@/lib/book-fold";
import { dispatchBrowserViewBoundsSync } from "@/lib/browser-view-bounds-sync";
import {
  useOptionalPaneContext,
  usePaneSecondaryPanelRegistration,
  type PaneSecondaryPanelViewModel,
} from "@/views/thread-detail/PaneContext";
import {
  getPanelCollapseTransitionClass,
  PanelCollapseTransitionsReadyContext,
  usePanelCollapseTransitionsReady,
} from "./panelTransitionTokens";
import {
  SecondaryPanelWidthPercentAtomContext,
  type SecondaryPanelWidthPercentAtom,
} from "./threadSecondaryPanelAtoms";
import {
  isCompactSidebarDrawerShowing,
  subscribeCompactSidebarDrawerShowing,
} from "@/components/ui/sidebar-mobile-drawer-visibility";
import {
  SecondaryPanelMinimumContext,
  useSecondaryPanelSizing,
} from "./secondaryPanelSizing";

const FULL_PANEL_SIZE_PERCENT = 100;

function noopToggleMainCollapse(): void {}

export interface SecondaryPanelRenderArgs {
  presentation: "inline" | "drawer";
  canShowNativeBrowserView: boolean;
  isMainCollapsed: boolean;
  onToggleMainCollapse: () => void;
  resizablePanelId?: string;
}

interface SecondaryPanelLayoutProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSwipeOpen?: () => void;
  panelGroupKey?: Key;
  resetKey: Key;
  contentKey: string;
  drawerLabel: string;
  drawerFallback: ReactNode;
  mainPanelId: string;
  mainHeader?: ReactNode;
  main: ReactNode;
  collapse?: {
    active: boolean;
    onToggle: () => void;
  };
  renderPanel: (args: SecondaryPanelRenderArgs) => ReactNode;
  renderHostedPanel?: (panel: ReactNode) => ReactNode;
  composerHost: PluginComposerHost | null;
  widthPercentAtom: SecondaryPanelWidthPercentAtom;
}

export function SecondaryPanelLayout({
  open,
  onToggle,
  onClose,
  onSwipeOpen,
  panelGroupKey,
  resetKey,
  contentKey,
  drawerLabel,
  drawerFallback,
  mainPanelId,
  mainHeader,
  main,
  collapse,
  renderPanel: renderWorkspacePanel,
  renderHostedPanel,
  composerHost,
  widthPercentAtom,
}: SecondaryPanelLayoutProps) {
  const { ref: sizingRef, minimum: minimumSize } = useSecondaryPanelSizing();
  const paneContext = useOptionalPaneContext();
  const renderPanel = useCallback(
    (args: SecondaryPanelRenderArgs) => (
      <SecondaryPanelWidthPercentAtomContext.Provider value={widthPercentAtom}>
        {renderWorkspacePanel(args)}
      </SecondaryPanelWidthPercentAtomContext.Provider>
    ),
    [renderWorkspacePanel, widthPercentAtom],
  );
  const secondaryPanelHost = paneContext?.secondaryPanelHost ?? null;
  const renderAsDrawer = useIsCompactViewport();
  const sidebarDrawerShowing = useSyncExternalStore(
    subscribeCompactSidebarDrawerShowing,
    isCompactSidebarDrawerShowing,
    () => false,
  );
  const previousSidebarDrawerShowing = useRef(sidebarDrawerShowing);
  useEffect(() => {
    const sidebarOpened =
      sidebarDrawerShowing && !previousSidebarDrawerShowing.current;
    previousSidebarDrawerShowing.current = sidebarDrawerShowing;
    if (!renderAsDrawer || !open || !sidebarOpened) return;
    onClose();
  }, [onClose, open, renderAsDrawer, sidebarDrawerShowing]);
  const swapsWholePages = usePageLayout() !== null;
  const collapseTransitionsReady = usePanelCollapseTransitionsReady(
    resetKey,
    !renderAsDrawer,
  );
  const transitionsReady = collapseTransitionsReady && !swapsWholePages;
  const persistedSecondaryWidthPercent = useAtomValue(widthPercentAtom);
  const ownsInlinePanel = !renderAsDrawer && secondaryPanelHost === null;
  useBookFoldPanelRegistration(
    ownsInlinePanel ? { open, show: onToggle } : null,
  );
  const isMainCollapsed = open && !renderAsDrawer && collapse?.active === true;

  const horizontalPanelGroupRef = useRef<ImperativePanelGroupHandle | null>(
    null,
  );
  useLayoutEffect(() => {
    const group = horizontalPanelGroupRef.current;
    if (group === null || renderAsDrawer) {
      return;
    }
    if (group.getLayout().length !== 2) {
      return;
    }

    if (!open) {
      group.setLayout([FULL_PANEL_SIZE_PERCENT, 0]);
      return;
    }
    if (isMainCollapsed) {
      group.setLayout([0, FULL_PANEL_SIZE_PERCENT]);
      return;
    }

    group.setLayout([
      FULL_PANEL_SIZE_PERCENT - persistedSecondaryWidthPercent,
      persistedSecondaryWidthPercent,
    ]);
  }, [isMainCollapsed, open, persistedSecondaryWidthPercent, renderAsDrawer]);

  const [isCompactDrawerContentSettled, setIsCompactDrawerContentSettled] =
    useState(false);
  const { isContentRealized: isPanelRealized, realizeContent: realizePanel } =
    useResponsiveDrawerRealization({
      open,
      enabled: renderAsDrawer,
    });
  const compactDrawerContentSettleFrameRef = useRef<number | null>(null);
  const compactDrawerContentSettleGenerationRef = useRef(0);
  const compactDrawerContentSettleStateRef = useRef({
    open,
    renderAsDrawer,
    resetKey,
  });

  useLayoutEffect(() => {
    compactDrawerContentSettleStateRef.current = {
      open,
      renderAsDrawer,
      resetKey,
    };
  }, [open, renderAsDrawer, resetKey]);

  const cancelCompactDrawerContentSettleFrame = useCallback(() => {
    compactDrawerContentSettleGenerationRef.current += 1;
    if (compactDrawerContentSettleFrameRef.current === null) {
      return;
    }
    window.cancelAnimationFrame(compactDrawerContentSettleFrameRef.current);
    compactDrawerContentSettleFrameRef.current = null;
  }, []);

  const [settleInputs, setSettleInputs] = useState({
    open,
    renderAsDrawer,
    resetKey,
  });
  if (
    settleInputs.open !== open ||
    settleInputs.renderAsDrawer !== renderAsDrawer ||
    settleInputs.resetKey !== resetKey
  ) {
    setSettleInputs({ open, renderAsDrawer, resetKey });
    setIsCompactDrawerContentSettled(false);
  }
  useLayoutEffect(() => {
    cancelCompactDrawerContentSettleFrame();
  }, [cancelCompactDrawerContentSettleFrame, open, renderAsDrawer, resetKey]);

  useLayoutEffect(
    () => () => {
      cancelCompactDrawerContentSettleFrame();
    },
    [cancelCompactDrawerContentSettleFrame],
  );

  const handleDrawerContentAnimationEnd = useCallback(
    (animationEndedOpen: boolean) => {
      if (!animationEndedOpen) {
        return;
      }
      const currentState = compactDrawerContentSettleStateRef.current;
      if (!currentState.open || !currentState.renderAsDrawer) {
        return;
      }

      cancelCompactDrawerContentSettleFrame();
      const requestGeneration = compactDrawerContentSettleGenerationRef.current;
      const requestResetKey = currentState.resetKey;
      compactDrawerContentSettleFrameRef.current = window.requestAnimationFrame(
        () => {
          compactDrawerContentSettleFrameRef.current = null;
          const latestState = compactDrawerContentSettleStateRef.current;
          if (
            compactDrawerContentSettleGenerationRef.current !==
              requestGeneration ||
            latestState.resetKey !== requestResetKey ||
            !latestState.open ||
            !latestState.renderAsDrawer
          ) {
            return;
          }

          dispatchBrowserViewBoundsSync();

          const stateAfterSync = compactDrawerContentSettleStateRef.current;
          if (
            compactDrawerContentSettleGenerationRef.current ===
              requestGeneration &&
            stateAfterSync.resetKey === requestResetKey &&
            stateAfterSync.open &&
            stateAfterSync.renderAsDrawer
          ) {
            setIsCompactDrawerContentSettled(true);
            realizePanel();
          }
        },
      );
    },
    [cancelCompactDrawerContentSettleFrame, realizePanel],
  );

  const canShowNativeBrowserView = renderAsDrawer
    ? open && isCompactDrawerContentSettled
    : open && (secondaryPanelHost === null || paneContext?.isFocused === true);
  const resizablePanelId =
    secondaryPanelHost === null || paneContext === null
      ? undefined
      : `thread-detail-secondary-panel-${paneContext.paneId}`;

  const inlinePanel = useMemo(
    () =>
      renderAsDrawer
        ? null
        : renderPanel({
            presentation: "inline",
            canShowNativeBrowserView,
            isMainCollapsed,
            onToggleMainCollapse: collapse?.onToggle ?? noopToggleMainCollapse,
            resizablePanelId,
          }),
    [
      canShowNativeBrowserView,
      collapse?.onToggle,
      isMainCollapsed,
      renderAsDrawer,
      renderPanel,
      resizablePanelId,
    ],
  );
  const drawerPanel = useMemo(
    () =>
      renderAsDrawer
        ? renderPanel({
            presentation: "drawer",
            canShowNativeBrowserView,
            isMainCollapsed: false,
            onToggleMainCollapse: collapse?.onToggle ?? noopToggleMainCollapse,
          })
        : null,
    [canShowNativeBrowserView, collapse?.onToggle, renderAsDrawer, renderPanel],
  );
  const hostedPanelModel = useMemo<PaneSecondaryPanelViewModel>(
    () => ({
      composerHost,
      contentKey,
      isMainCollapsed,
      isOpen: open,
      panel: renderHostedPanel?.(inlinePanel) ?? inlinePanel,
      onToggle,
      transitionsReady,
      widthPercentAtom,
    }),
    [
      composerHost,
      contentKey,
      inlinePanel,
      isMainCollapsed,
      onToggle,
      open,
      renderHostedPanel,
      transitionsReady,
      widthPercentAtom,
    ],
  );
  usePaneSecondaryPanelRegistration(secondaryPanelHost, hostedPanelModel);

  const mainContent = (
    <div
      data-split-pane-id={
        secondaryPanelHost === null ? paneContext?.paneId : undefined
      }
      inert={isMainCollapsed}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col transition-opacity",
        secondaryPanelHost === null && "h-full",
        getPanelCollapseTransitionClass(transitionsReady),
        isMainCollapsed && "opacity-0",
      )}
    >
      {secondaryPanelHost === null ? mainHeader : null}
      {main}
    </div>
  );

  if (secondaryPanelHost !== null) {
    return (
      <>
        {mainHeader}
        {mainContent}
      </>
    );
  }

  return (
    <PanelCollapseTransitionsReadyContext.Provider value={transitionsReady}>
      <div ref={sizingRef} className="flex min-h-0 w-full min-w-0 flex-1">
        <PanelGroup
          key={panelGroupKey ?? resetKey}
          ref={horizontalPanelGroupRef}
          data-split-resize-grid-root=""
          data-secondary-panel-layout={isMainCollapsed ? "panel" : "split"}
          direction="horizontal"
          className="@container h-full min-w-0 flex-1"
          style={{ overflow: "clip" }}
        >
          <Panel
            id={mainPanelId}
            {...(collapse === undefined
              ? {}
              : { collapsible: true, collapsedSize: 0 })}
            defaultSize={
              isMainCollapsed
                ? 0
                : open && !renderAsDrawer
                  ? FULL_PANEL_SIZE_PERCENT - persistedSecondaryWidthPercent
                  : FULL_PANEL_SIZE_PERCENT
            }
            minSize={minimumSize.min * 100}
            order={1}
            style={{ overflow: "clip" }}
            className={cn(
              "min-w-0 transition-[flex-grow,flex-basis]",
              getPanelCollapseTransitionClass(transitionsReady),
            )}
          >
            {mainContent}
          </Panel>
          <SecondaryPanelMinimumContext.Provider value={minimumSize}>
            {inlinePanel}
          </SecondaryPanelMinimumContext.Provider>
        </PanelGroup>
      </div>
      {renderAsDrawer ? (
        <CompactSecondaryPanelShelf
          open={open}
          onClose={onClose}
          onOpen={onSwipeOpen}
          srLabel={drawerLabel}
          onContentAnimationEnd={handleDrawerContentAnimationEnd}
        >
          {isPanelRealized ? drawerPanel : drawerFallback}
        </CompactSecondaryPanelShelf>
      ) : null}
    </PanelCollapseTransitionsReadyContext.Provider>
  );
}
