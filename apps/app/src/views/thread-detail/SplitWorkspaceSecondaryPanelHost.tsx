import { preloadThreadSecondaryPanel } from "@/components/secondary-panel/lazySecondaryPanelComponents";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { RESET } from "jotai/utils";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { Button } from "@bb/shared-ui/button";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import {
  useAppCommandHandler,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { secondaryPanelWidthPercentAtom } from "@/components/secondary-panel/threadSecondaryPanelAtoms";
import {
  SecondaryPanelMinimumContext,
  useSecondaryPanelSizing,
} from "@/components/secondary-panel/secondaryPanelSizing";
import {
  SecondaryPanelHostLayoutContext,
  type SecondaryPanelHostLayout,
} from "@/components/secondary-panel/SecondaryPanelHostLayoutContext";
import {
  RIGHT_PANEL_TOGGLE_BUTTON_CLASS,
  RIGHT_PANEL_TOGGLE_ICON_NAME,
  RIGHT_PANEL_TOGGLE_SHORTCUT_HINT_CLASS,
} from "@/components/secondary-panel/panelToggleControlState";
import {
  getPanelCollapseTransitionClass,
  PanelCollapseTransitionsReadyContext,
  PANEL_RESIZE_HANDLE_LAYER_CLASS,
  PANEL_RESIZE_HIT_TARGET_CLASS,
} from "@/components/secondary-panel/panelTransitionTokens";
import {
  getBbDesktopInfo,
  MACOS_APP_REGION_NO_DRAG_CLASS,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_TITLE_BAR_CONTROL_SIZE_CLASS,
  MACOS_TITLE_BAR_PINNED_TOGGLE_CLASS,
  shouldUseMacosDesktopChrome,
} from "@/lib/bb-desktop";
import { useIsSidebarFramed } from "@/components/ui/sidebar.js";
import { PluginComposerHostProvider } from "@/components/plugin/plugin-composer-host";
import { usePanelResizeSnap } from "@/components/secondary-panel/usePanelResizeSnap";
import {
  type PaneSecondaryPanelRegistry,
  usePaneSecondaryPanelModel,
} from "@/components/panes/PaneContext";

const MAIN_PANEL_OPEN_SIZE_PERCENT = 100;

interface SplitWorkspaceSecondaryPanelHostProps {
  children: ReactNode;
  focusedPaneId: string;
  isPaneMaximized: boolean;
  registry: PaneSecondaryPanelRegistry;
}

export function SplitWorkspaceSecondaryPanelHost({
  children,
  focusedPaneId,
  isPaneMaximized,
  registry,
}: SplitWorkspaceSecondaryPanelHostProps) {
  const { ref: sizingRef, minimum: minimumSize } = useSecondaryPanelSizing(1);
  const model = usePaneSecondaryPanelModel(registry, focusedPaneId);
  const panelGroupRef = useRef<ImperativePanelGroupHandle | null>(null);
  const widthPercentAtom =
    model?.widthPercentAtom ?? secondaryPanelWidthPercentAtom;
  const panelWidthPercent = useAtomValue(widthPercentAtom);
  const shortcut = useAppCommandShortcut("panel.toggle");

  const [isPanelVisible, setIsPanelVisible] = useState<boolean | null>(null);
  const isOpen = isPanelVisible ?? model?.isOpen ?? false;
  const [lastTarget, setLastTarget] = useState<{
    paneId: string;
    contentKey: string;
    isOpen: boolean;
  } | null>(null);
  const [visibilityPush, setVisibilityPush] = useState<{
    open: boolean;
  } | null>(null);
  if (model === null) {
    if (lastTarget !== null) setLastTarget(null);
  } else if (
    lastTarget === null ||
    lastTarget.paneId !== focusedPaneId ||
    lastTarget.contentKey !== model.contentKey ||
    lastTarget.isOpen !== model.isOpen
  ) {
    setLastTarget({
      paneId: focusedPaneId,
      contentKey: model.contentKey,
      isOpen: model.isOpen,
    });
    if (isPanelVisible === null) {
      setIsPanelVisible(model.isOpen);
    } else if (
      lastTarget !== null &&
      lastTarget.paneId === focusedPaneId &&
      lastTarget.contentKey === model.contentKey
    ) {
      setIsPanelVisible(model.isOpen);
    } else if (model.isOpen !== isPanelVisible) {
      setVisibilityPush({ open: isPanelVisible });
    }
  }
  const pushPanelVisibility = useEffectEvent((open: boolean) => {
    if (model !== null && model.isOpen !== open) model.onToggle();
  });
  useLayoutEffect(() => {
    if (visibilityPush === null) return;
    pushPanelVisibility(visibilityPush.open);
  }, [visibilityPush]);

  useEffect(() => {
    const group = panelGroupRef.current;
    if (group === null) return;
    if (group.getLayout().length !== 2) return;
    if (isPaneMaximized) {
      group.setLayout([MAIN_PANEL_OPEN_SIZE_PERCENT, 0]);
      return;
    }
    if (!isOpen) {
      group.setLayout([MAIN_PANEL_OPEN_SIZE_PERCENT, 0]);
      return;
    }
    if (model?.isMainCollapsed) {
      group.setLayout([0, MAIN_PANEL_OPEN_SIZE_PERCENT]);
      return;
    }
    group.setLayout([
      MAIN_PANEL_OPEN_SIZE_PERCENT - panelWidthPercent,
      panelWidthPercent,
    ]);
  }, [
    focusedPaneId,
    isOpen,
    isPaneMaximized,
    model?.isMainCollapsed,
    panelWidthPercent,
  ]);

  const toggleWindowPanel = () => {
    if (model !== null) {
      model.onToggle();
      return;
    }
    setIsPanelVisible((current) => !(current ?? false));
  };
  useAppCommandHandler("panel.toggle", () => {
    if (model !== null) return false;
    toggleWindowPanel();
    return true;
  });
  const [desktopInfo] = useState(getBbDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);
  const isSidebarFramed = useIsSidebarFramed();

  const setPanelWidthPercent = useSetAtom(widthPercentAtom);
  const lastEmptyPanelSizeRef = useRef(0);
  const handleEmptyPanelPointerResize = useCallback(
    (leadingFraction: number) => {
      panelGroupRef.current?.setLayout([
        leadingFraction * 100,
        (1 - leadingFraction) * 100,
      ]);
    },
    [],
  );
  const handleEmptyPanelResize = (size: number) => {
    if (size > 0) lastEmptyPanelSizeRef.current = size;
  };
  const handleEmptyPanelDragging = (isDragging: boolean) => {
    if (isDragging) return;
    if (lastEmptyPanelSizeRef.current <= 0) return;
    setPanelWidthPercent(lastEmptyPanelSizeRef.current);
  };
  const emptyPanelHitTargetRef = usePanelResizeSnap({
    onResize: handleEmptyPanelPointerResize,
    onDragging: handleEmptyPanelDragging,
    onReset: () => setPanelWidthPercent(RESET),
  });
  const handleEmptyPanelCollapse = () => {
    if (lastEmptyPanelSizeRef.current <= 0) return;
    setIsPanelVisible(false);
  };

  const transitionsReady = model?.transitionsReady ?? true;
  const toggleLabel = isOpen ? "Hide right panel" : "Show right panel";
  const toggleIconName = RIGHT_PANEL_TOGGLE_ICON_NAME;
  const showsCornerToggle = !isPaneMaximized && !(isOpen && model !== null);
  const pinsCornerToggle = showsCornerToggle && !isOpen;
  const hostLayout = useMemo<SecondaryPanelHostLayout>(
    () => ({ isOpen, isSuppressed: isPaneMaximized, pinsCornerToggle }),
    [isOpen, isPaneMaximized, pinsCornerToggle],
  );

  return (
    <SecondaryPanelHostLayoutContext.Provider value={hostLayout}>
      <div
        ref={sizingRef}
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        <div
          data-testid="split-workspace-panel-toggle"
          className={cn(
            "absolute right-4 top-2.5 z-40",
            !showsCornerToggle && "hidden",
            MACOS_APP_REGION_NO_DRAG_CLASS,
            usesDesktopChrome && MACOS_CHROME_CONTROL_AXIS_CLASS,
            usesDesktopChrome && [
              "flex h-7 items-center",
              MACOS_TITLE_BAR_CONTROL_SIZE_CLASS,
            ],
            isSidebarFramed && MACOS_TITLE_BAR_PINNED_TOGGLE_CLASS,
          )}
        >
          <AppCommandShortcutHint
            shortcut={shortcut}
            className={RIGHT_PANEL_TOGGLE_SHORTCUT_HINT_CLASS}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={RIGHT_PANEL_TOGGLE_BUTTON_CLASS}
            aria-label={
              shortcut ? `${toggleLabel} (${shortcut.label})` : toggleLabel
            }
            aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
            aria-expanded={isOpen}
            onPointerEnter={preloadThreadSecondaryPanel}
            onFocus={preloadThreadSecondaryPanel}
            onPointerDown={preloadThreadSecondaryPanel}
            onClick={toggleWindowPanel}
          >
            <Icon name={toggleIconName} />
          </Button>
        </div>
        <PanelGroup
          ref={panelGroupRef}
          data-split-resize-grid-root=""
          direction="horizontal"
          className="@container h-full min-w-0 flex-1"
          style={{ overflow: "clip" }}
        >
          <Panel
            id="split-workspace-main-panel"
            collapsible
            collapsedSize={0}
            defaultSize={
              isPaneMaximized
                ? MAIN_PANEL_OPEN_SIZE_PERCENT
                : model?.isMainCollapsed
                  ? 0
                  : isOpen
                    ? MAIN_PANEL_OPEN_SIZE_PERCENT - panelWidthPercent
                    : MAIN_PANEL_OPEN_SIZE_PERCENT
            }
            minSize={minimumSize.min * 100}
            order={1}
            style={{ overflow: "clip" }}
            className={cn(
              "min-w-0 transition-[flex-grow,flex-basis]",
              getPanelCollapseTransitionClass(transitionsReady),
            )}
          >
            <div className="relative flex h-full min-h-0 min-w-0">
              {children}
            </div>
          </Panel>
          <SecondaryPanelMinimumContext.Provider value={minimumSize}>
            {model === null ? (
              <>
                <PanelResizeHandle
                  id="split-workspace-empty-secondary-panel-handle"
                  disabled={!isOpen}
                  data-panel-resize-snap-handle=""
                  hitAreaMargins={{ coarse: 0, fine: 0 }}
                  tabIndex={-1}
                  className={cn(
                    "relative shrink-0 overflow-visible transition-[width,opacity,background-color] hover:bg-ring/40 data-[dragging=true]:bg-ring/40",
                    isSidebarFramed ? "bg-border" : "bg-border-seam",
                    PANEL_RESIZE_HANDLE_LAYER_CLASS,
                    getPanelCollapseTransitionClass(transitionsReady),
                    isOpen
                      ? "w-px cursor-col-resize opacity-100"
                      : "pointer-events-none w-0 opacity-0",
                  )}
                  aria-label="Resize right panel"
                >
                  <span
                    aria-hidden
                    ref={emptyPanelHitTargetRef}
                    data-panel-resize-hit-target=""
                    className={PANEL_RESIZE_HIT_TARGET_CLASS}
                  />
                </PanelResizeHandle>
                <Panel
                  id="split-workspace-empty-secondary-panel"
                  collapsible
                  collapsedSize={0}
                  defaultSize={isOpen ? panelWidthPercent : 0}
                  minSize={(1 - minimumSize.max) * 100}
                  maxSize={(1 - minimumSize.min) * 100}
                  onCollapse={handleEmptyPanelCollapse}
                  onResize={handleEmptyPanelResize}
                  order={2}
                  style={{ overflow: "clip" }}
                  className={cn(
                    "min-w-0 transition-[flex-grow,flex-basis]",
                    getPanelCollapseTransitionClass(transitionsReady),
                  )}
                >
                  <div
                    data-testid="split-workspace-empty-panel-state"
                    className="flex h-full min-h-0 flex-col overflow-hidden bg-background p-4 pt-12"
                  >
                    <EmptyStatePanel className="flex-1 rounded-lg">
                      This pane has no right panel.
                    </EmptyStatePanel>
                  </div>
                </Panel>
              </>
            ) : (
              <PluginComposerHostProvider
                key={focusedPaneId}
                value={model.composerHost}
              >
                <PanelCollapseTransitionsReadyContext.Provider
                  value={transitionsReady}
                >
                  {model.panel}
                </PanelCollapseTransitionsReadyContext.Provider>
              </PluginComposerHostProvider>
            )}
          </SecondaryPanelMinimumContext.Provider>
        </PanelGroup>
      </div>
    </SecondaryPanelHostLayoutContext.Provider>
  );
}
