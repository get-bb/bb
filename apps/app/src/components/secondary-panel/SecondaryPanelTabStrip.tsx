import {
  type CSSProperties,
  type MouseEventHandler,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@bb/shared-ui/context-menu";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { TabPill } from "@/components/ui/tab-pill";
import { useDragClickSuppression } from "@bb/shared-ui/use-drag-click-suppression";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  MACOS_APP_REGION_NO_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
} from "@/lib/bb-desktop";
import {
  PANEL_TAB_DRAG_DISTANCE_PX,
  type SecondaryPanelRenderableTab,
  type SecondaryPanelTabReorderHandler,
} from "./secondaryPanelTab";

const CHEVRON_SCROLL_STEP_PX = 140;

const TAB_STRIP_SCROLL_BUTTON_CLASS =
  "h-7 w-(--tab-scroll-width) rounded-md p-0 [&_[data-icon-root]]:size-3.5 max-md:pointer-coarse:h-9 max-md:pointer-coarse:[&_[data-icon-root]]:size-5";

const EDGE_EPSILON_PX = 1;

const TAB_STRIP_FADE_STOPS =
  "transparent var(--tab-scroll-width), black var(--tab-scroll-inset)";

class InertTouchSensor extends TouchSensor {
  static override setup(): () => void {
    return () => {};
  }
}

interface TabStripOverflowState {
  hasOverflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

const INITIAL_OVERFLOW_STATE: TabStripOverflowState = {
  hasOverflow: false,
  canScrollLeft: false,
  canScrollRight: false,
};

export interface SecondaryPanelTabStripProps {
  activeTabId: string | null;
  tabs: readonly SecondaryPanelRenderableTab[];
  onBeginTabDrag?: (
    tabId: string,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onReorderTab: SecondaryPanelTabReorderHandler;
  usesDesktopChrome: boolean;
  isPanelOpen: boolean;
}

export type SecondaryPanelTabCloseScope = "self" | "others" | "right";

export function secondaryPanelTabsToClose(
  tabs: readonly SecondaryPanelRenderableTab[],
  tabId: string,
  scope: SecondaryPanelTabCloseScope,
): SecondaryPanelRenderableTab[] {
  const index = tabs.findIndex((tab) => tab.tab.id === tabId);
  if (index === -1) {
    return [];
  }
  const candidates =
    scope === "self"
      ? tabs.slice(index, index + 1)
      : scope === "right"
        ? tabs.slice(index + 1)
        : tabs.filter((tab) => tab.tab.id !== tabId);
  return candidates.filter((tab) => !tab.isPinned);
}

interface SortablePanelTabProps {
  isActive: boolean;
  activeTabRef: RefObject<HTMLDivElement | null>;
  contextMenuDisabled: boolean;
  dragDisabled: boolean;
  noDragClass: string | null;
  onCloseTabs: (tabId: string, scope: SecondaryPanelTabCloseScope) => void;
  tabs: readonly SecondaryPanelRenderableTab[];
  onBeginTabDrag?: (
    tabId: string,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  tab: SecondaryPanelRenderableTab;
}

export function SecondaryPanelTabStrip({
  activeTabId,
  tabs,
  onBeginTabDrag,
  onReorderTab,
  usesDesktopChrome,
  isPanelOpen,
}: SecondaryPanelTabStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const leftScrollButtonRef = useRef<HTMLButtonElement>(null);
  const rightScrollButtonRef = useRef<HTMLButtonElement>(null);
  const [overflow, setOverflow] = useState<TabStripOverflowState>(
    INITIAL_OVERFLOW_STATE,
  );
  const maxScrollLeftRef = useRef(0);
  const stripWidthRef = useRef(0);
  const hasOverflowRef = useRef(false);
  const scrollFrameRef = useRef<number | null>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const {
    beginDragClickSuppression,
    clearDragClickSuppressionSoon,
    consumeDragClickSuppression,
  } = useDragClickSuppression();
  const dragDisabled = tabs.length < 2;
  const mouseSensor = useSensor(MouseSensor, {
    activationConstraint: { distance: { x: PANEL_TAB_DRAG_DISTANCE_PX } },
  });
  const touchSensor = useSensor(
    isPanelOpen && !dragDisabled ? TouchSensor : InertTouchSensor,
    { activationConstraint: { delay: 200, tolerance: 6 } },
  );
  const sensors = useSensors(mouseSensor, touchSensor);
  const tabIds = useMemo(() => tabs.map((tab) => tab.tab.id), [tabs]);
  const draggingTab =
    draggingTabId === null
      ? null
      : (tabs.find((tab) => tab.tab.id === draggingTabId) ?? null);

  const applyEdgeFlags = useCallback(() => {
    const viewport = viewportRef.current;
    if (viewport === null) {
      return;
    }
    const maxScrollLeft = maxScrollLeftRef.current;
    const hasOverflow = hasOverflowRef.current;
    const isScrollable = hasOverflow && maxScrollLeft > EDGE_EPSILON_PX;
    const { scrollLeft } = viewport;
    const canScrollLeft = isScrollable && scrollLeft > EDGE_EPSILON_PX;
    const canScrollRight =
      isScrollable && scrollLeft < maxScrollLeft - EDGE_EPSILON_PX;
    setOverflow((prev) =>
      prev.hasOverflow === hasOverflow &&
      prev.canScrollLeft === canScrollLeft &&
      prev.canScrollRight === canScrollRight
        ? prev
        : { hasOverflow, canScrollLeft, canScrollRight },
    );
  }, []);

  const revealActiveTab = useCallback(() => {
    activeTabRef.current?.scrollIntoView({
      inline: "nearest",
      block: "nearest",
    });
  }, []);

  const measureCapacity = useCallback(() => {
    const strip = stripRef.current;
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (strip === null || viewport === null || content === null) {
      return;
    }
    const stripWidth = strip.clientWidth;
    const hasOverflow = content.scrollWidth > stripWidth + EDGE_EPSILON_PX;
    if (
      hasOverflow &&
      hasOverflowRef.current &&
      stripWidth < stripWidthRef.current
    ) {
      revealActiveTab();
    }
    stripWidthRef.current = stripWidth;
    hasOverflowRef.current = hasOverflow;
    maxScrollLeftRef.current = hasOverflow
      ? Math.max(0, viewport.scrollWidth - viewport.clientWidth)
      : 0;
    applyEdgeFlags();
  }, [applyEdgeFlags, revealActiveTab]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) {
      return;
    }
    const handleScroll = () => {
      if (scrollFrameRef.current !== null) {
        return;
      }
      scrollFrameRef.current = window.requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        applyEdgeFlags();
      });
    };
    viewport.addEventListener("scroll", handleScroll, { passive: true });
    const unobserve = observeSharedResize(
      [stripRef.current, viewport, contentRef.current].filter(
        (target) => target !== null,
      ),
      { read: () => undefined, write: measureCapacity },
    );
    return () => {
      viewport.removeEventListener("scroll", handleScroll);
      unobserve();
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
    };
  }, [applyEdgeFlags, measureCapacity]);

  useEffect(() => {
    measureCapacity();
  }, [tabs, measureCapacity]);

  useEffect(() => {
    void document.fonts?.ready?.then(() => measureCapacity());
  }, [measureCapacity]);

  useLayoutEffect(() => {
    revealActiveTab();
  }, [activeTabId, overflow.hasOverflow, revealActiveTab]);

  useLayoutEffect(() => {
    const focusedElement = document.activeElement;
    const activeTabButton =
      activeTabRef.current?.querySelector<HTMLButtonElement>("button") ?? null;
    if (
      !overflow.canScrollLeft &&
      focusedElement === leftScrollButtonRef.current
    ) {
      (overflow.canScrollRight
        ? rightScrollButtonRef.current
        : activeTabButton
      )?.focus();
      return;
    }
    if (
      !overflow.canScrollRight &&
      focusedElement === rightScrollButtonRef.current
    ) {
      (overflow.canScrollLeft
        ? leftScrollButtonRef.current
        : activeTabButton
      )?.focus();
    }
  }, [overflow.canScrollLeft, overflow.canScrollRight]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) {
      return;
    }
    const handleWheel = (event: WheelEvent) => {
      if (
        event.deltaY === 0 ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      ) {
        return;
      }
      const maxScrollLeft = maxScrollLeftRef.current;
      if (maxScrollLeft <= EDGE_EPSILON_PX) {
        return;
      }
      const { scrollLeft } = viewport;
      const canScrollInWheelDirection =
        event.deltaY > 0
          ? scrollLeft < maxScrollLeft - EDGE_EPSILON_PX
          : scrollLeft > EDGE_EPSILON_PX;
      if (!canScrollInWheelDirection) {
        return;
      }
      viewport.scrollLeft = Math.min(
        maxScrollLeft,
        Math.max(0, scrollLeft + event.deltaY),
      );
      event.preventDefault();
    };
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", handleWheel);
    };
  }, []);

  const scrollByStep = useCallback((direction: -1 | 1) => {
    viewportRef.current?.scrollBy({
      left: direction * CHEVRON_SCROLL_STEP_PX,
      behavior: "smooth",
    });
  }, []);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      setDraggingTabId(String(event.active.id));
      beginDragClickSuppression();
    },
    [beginDragClickSuppression],
  );
  const handleDragCancel = useCallback(() => {
    setDraggingTabId(null);
    clearDragClickSuppressionSoon();
  }, [clearDragClickSuppressionSoon]);
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingTabId(null);
      clearDragClickSuppressionSoon();
      if (!event.over) {
        return;
      }
      const activeTabId = String(event.active.id);
      const overTabId = String(event.over.id);
      if (activeTabId === overTabId) {
        return;
      }
      onReorderTab({ activeTabId, overTabId });
    },
    [clearDragClickSuppressionSoon, onReorderTab],
  );
  const handleClickCapture = useCallback<MouseEventHandler<HTMLDivElement>>(
    (event) => {
      if (!consumeDragClickSuppression()) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    },
    [consumeDragClickSuppression],
  );

  const isCompactViewport = useIsCompactViewport();
  const handleCloseTabs = useCallback(
    (tabId: string, scope: SecondaryPanelTabCloseScope) => {
      const tabsToClose = secondaryPanelTabsToClose(tabs, tabId, scope);
      const closesActiveTab = tabsToClose.some(
        (tab) => tab.tab.id === activeTabId,
      );
      if (scope !== "self" && closesActiveTab) {
        tabs.find((tab) => tab.tab.id === tabId)?.onSelect();
      }
      for (const tab of tabsToClose) {
        tab.onClose();
      }
    },
    [activeTabId, tabs],
  );

  const noDragClass = usesDesktopChrome ? MACOS_WINDOW_NO_DRAG_CLASS : null;
  const chevronNoDragClass = usesDesktopChrome
    ? MACOS_APP_REGION_NO_DRAG_CLASS
    : null;
  const dndTabs = useMemo(
    () => (
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={tabIds}
          strategy={horizontalListSortingStrategy}
        >
          {tabs.map((tab) => (
            <SortablePanelTab
              key={tab.tab.id}
              activeTabRef={activeTabRef}
              contextMenuDisabled={isCompactViewport}
              dragDisabled={dragDisabled}
              isActive={tab.tab.id === activeTabId}
              noDragClass={noDragClass}
              onBeginTabDrag={onBeginTabDrag}
              onCloseTabs={handleCloseTabs}
              tab={tab}
              tabs={tabs}
            />
          ))}
        </SortableContext>
        {createPortal(
          <DragOverlay className="cursor-grabbing">
            {draggingTab === null ? null : (
              <PanelTab
                isActive={draggingTab.tab.id === activeTabId}
                tab={draggingTab}
              />
            )}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    ),
    [
      sensors,
      handleDragStart,
      handleDragCancel,
      handleDragEnd,
      tabIds,
      tabs,
      dragDisabled,
      isCompactViewport,
      noDragClass,
      onBeginTabDrag,
      handleCloseTabs,
      draggingTab,
      activeTabId,
    ],
  );

  return (
    <div
      ref={stripRef}
      data-testid="secondary-panel-tab-strip"
      className="group relative flex min-w-0 items-center [--tab-scroll-width:1.25rem] max-md:pointer-coarse:[--tab-scroll-width:2.25rem] [&_[data-tab-pill-close]]:text-muted-foreground/70 [&_[data-tab-pill-close]:hover]:text-foreground [&_[data-tab-pill-close]_[data-icon-root]]:size-3"
    >
      <TabStripScrollButton
        buttonRef={leftScrollButtonRef}
        direction="left"
        canScroll={overflow.canScrollLeft}
        className={chevronNoDragClass}
        onClick={() => scrollByStep(-1)}
      />
      <div
        ref={viewportRef}
        onClickCapture={handleClickCapture}
        className={cn(
          "no-scrollbar min-w-0 overflow-x-auto overflow-y-hidden [--tab-scroll-inset:calc(var(--tab-scroll-width)_+_1.5rem)] scroll-px-(--tab-scroll-inset) mask-intersect",
          usesDesktopChrome && MACOS_APP_REGION_NO_DRAG_CLASS,
        )}
        style={{
          maskImage: [
            overflow.canScrollLeft &&
              `linear-gradient(to right, ${TAB_STRIP_FADE_STOPS})`,
            overflow.canScrollRight &&
              `linear-gradient(to left, ${TAB_STRIP_FADE_STOPS})`,
          ]
            .filter(Boolean)
            .join(", "),
        }}
      >
        <div
          ref={contentRef}
          onFocus={(event) => {
            if (
              overflow.hasOverflow &&
              event.target.matches(":focus-visible")
            ) {
              event.target.scrollIntoView({
                inline: "nearest",
                block: "nearest",
              });
            }
          }}
          data-secondary-panel-tab-content
          className="flex w-max items-center gap-1"
        >
          {dndTabs}
        </div>
      </div>
      <TabStripScrollButton
        buttonRef={rightScrollButtonRef}
        direction="right"
        canScroll={overflow.canScrollRight}
        className={chevronNoDragClass}
        onClick={() => scrollByStep(1)}
      />
    </div>
  );
}

function SortablePanelTab({
  activeTabRef,
  contextMenuDisabled,
  dragDisabled,
  isActive,
  noDragClass,
  onBeginTabDrag,
  onCloseTabs,
  tab,
  tabs,
}: SortablePanelTabProps) {
  const { isDragging, listeners, setNodeRef, transform, transition } =
    useSortable({
      id: tab.tab.id,
      disabled: dragDisabled,
    });
  const { onPointerDown: sortablePointerDown, ...sortableListeners } =
    listeners ?? {};
  const setTabRef = useCallback(
    (element: HTMLDivElement | null) => {
      setNodeRef(element);
      if (isActive) {
        activeTabRef.current = element;
      }
    },
    [activeTabRef, isActive, setNodeRef],
  );
  const style = useMemo<CSSProperties>(
    () => ({
      transform: CSS.Translate.toString(transform),
      transition,
    }),
    [transform, transition],
  );

  const tabId = tab.tab.id;
  const canCloseSelf =
    secondaryPanelTabsToClose(tabs, tabId, "self").length > 0;
  const canCloseOthers =
    secondaryPanelTabsToClose(tabs, tabId, "others").length > 0;
  const canCloseRight =
    secondaryPanelTabsToClose(tabs, tabId, "right").length > 0;

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild disabled={contextMenuDisabled}>
        <div
          ref={setTabRef}
          style={style}
          className={cn(
            "shrink-0",
            !dragDisabled && "cursor-grab active:cursor-grabbing",
            isDragging && "opacity-40",
            noDragClass,
          )}
          onPointerDown={(event) => {
            onBeginTabDrag?.(tabId, event);
            sortablePointerDown?.(event);
          }}
          {...sortableListeners}
        >
          <PanelTab tab={tab} isActive={isActive} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={`${tab.label} tab actions`}>
        <ContextMenuItem
          disabled={!canCloseSelf}
          onSelect={() => onCloseTabs(tabId, "self")}
        >
          Close tab
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={!canCloseOthers}
          onSelect={() => onCloseTabs(tabId, "others")}
        >
          Close other tabs
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!canCloseRight}
          onSelect={() => onCloseTabs(tabId, "right")}
        >
          Close tabs to the right
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

interface TabStripScrollButtonProps {
  buttonRef: RefObject<HTMLButtonElement | null>;
  direction: "left" | "right";
  canScroll: boolean;
  className: string | null;
  onClick: () => void;
}

function TabStripScrollButton({
  buttonRef,
  direction,
  canScroll,
  className,
  onClick,
}: TabStripScrollButtonProps) {
  const label = direction === "left" ? "Scroll tabs left" : "Scroll tabs right";
  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="ghost"
      size="sm"
      tabIndex={canScroll ? 0 : -1}
      aria-hidden={!canScroll}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "absolute z-20 text-muted-foreground/70 shadow-none",
        direction === "left" ? "left-0" : "right-0",
        canScroll
          ? TAB_STRIP_SCROLL_BUTTON_CLASS
          : "h-7 w-0 overflow-hidden p-0 max-md:pointer-coarse:h-9",
        "transition-opacity",
        canScroll
          ? "pointer-events-auto opacity-100"
          : "pointer-events-none opacity-0",
        className,
      )}
    >
      <Icon name={direction === "left" ? "ChevronLeft" : "ChevronRight"} />
    </Button>
  );
}

function PanelTab({
  tab,
  isActive,
}: {
  tab: SecondaryPanelRenderableTab;
  isActive: boolean;
}) {
  const title =
    tab.statusLabel === null ? tab.label : `${tab.label} (${tab.statusLabel})`;
  return (
    <TabPill
      label={tab.label}
      leadingVisual={tab.leadingVisual}
      secondaryLabel={tab.statusLabel === null ? null : `(${tab.statusLabel})`}
      title={title}
      isActive={isActive}
      onSelect={tab.onSelect}
      labelMaxWidthClass="max-w-[160px]"
      enlargeCloseTargetOnCoarsePointer={
        tab.tab.kind === "workspace-file-preview" ||
        tab.tab.kind === "host-file-preview" ||
        tab.tab.kind === "thread-storage-file-preview" ||
        tab.tab.kind === "attachment-file-preview"
      }
      closeAction={
        tab.isPinned
          ? null
          : {
              onClose: tab.onClose,
              closeLabel: `Close ${tab.label}`,
            }
      }
    />
  );
}
