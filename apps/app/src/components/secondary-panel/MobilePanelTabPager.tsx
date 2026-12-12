import { playGestureCommitHaptic } from "@/lib/native-shell/gesture-haptic";
import type * as React from "react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import {
  createVelocityTracker,
  GESTURE_SETTLE_EASING,
  prefersReducedMotion,
  rubberbandClamp,
  settleGestureRelease,
  type VelocityTracker,
} from "@bb/shared-ui/lib/gesture-physics";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import {
  ensureActiveTouchTracker,
  resolveSingleStartTouch,
} from "@/components/ui/gesture-dom";
import { TabPill } from "@/components/ui/tab-pill";
import { MACOS_APP_REGION_NO_DRAG_CLASS } from "@/lib/bb-desktop";
import { PANEL_TAB_CONTROL_CLASS } from "./panelChromeClasses";

const MAX_TAB_WIDTH_PX = 144;
const TAB_GAP_PX = 4;
const PAGE_INTENT_PX = 10;
const UNTRACKED_PAGE_MIN_PX = 30;
const PAGE_SETTLE_MS = 220;
const CLICK_SUPPRESSION_MS = 500;

type PageStep = { previous: number | null; next: number | null };

type PageDrag = {
  id: number;
  startX: number;
  startY: number;
  baseOffset: number;
  deltaX: number;
  interruptsSettle: boolean;
  paging: boolean;
  step: PageStep;
  velocity: VelocityTracker;
};

function readTranslateX(element: HTMLElement): number {
  const transform = getComputedStyle(element).transform;
  const matrix = /matrix\(([^)]+)\)/.exec(transform);
  if (matrix !== null) return Number(matrix[1]!.split(",")[4] ?? 0);
  const translate = /translateX\((-?[\d.]+)px\)/.exec(transform);
  return translate === null ? 0 : Number(translate[1]);
}

function trackedTouch(
  touches: ArrayLike<Touch | React.Touch>,
  id: number,
): Touch | React.Touch | null {
  for (let index = 0; index < touches.length; index += 1) {
    const touch = touches[index];
    if (touch?.identifier === id) return touch;
  }
  return null;
}

interface MobilePanelTab {
  id: string;
  label: string;
  ariaLabel: string;
  leadingVisual: ReactNode;
  onSelect: () => void;
  onClose: (() => void) | null;
}

interface MobilePanelTabPagerProps {
  activeTabId: string | null;
  fixedTabs: readonly Omit<MobilePanelTab, "onClose">[];
  tabs: readonly MobilePanelTab[];
  newTabControl: ReactNode;
}

export function MobilePanelTabPager({
  activeTabId,
  fixedTabs,
  tabs,
  newTabControl,
}: MobilePanelTabPagerProps) {
  const pageDrag = useRef<PageDrag | null>(null);
  const settleTimer = useRef<number | null>(null);
  const [isPaging, setIsPaging] = useState(false);
  const suppressClickUntil = useRef(0);
  const navigationRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const activeContentTabId = activeTab?.id ?? null;
  const [lastContentTabId, setLastContentTabId] = useState(activeContentTabId);
  const displayedIndex = Math.max(
    0,
    tabs.findIndex(
      (tab) => tab.id === (activeContentTabId ?? lastContentTabId),
    ),
  );
  const [visible, setVisible] = useState({
    start: displayedIndex,
    end: displayedIndex + 1,
    width: MAX_TAB_WIDTH_PX,
    offset: 0,
    available: MAX_TAB_WIDTH_PX,
  });
  const previousTab = tabs[displayedIndex - 1];
  const nextTab = tabs[displayedIndex + 1];
  const restingTransform = `translateX(-${visible.offset}px)`;

  const pageStep = (): PageStep => {
    const children = contentRef.current?.children;
    const widthAt = (index: number) => {
      const width = children?.item(index)?.getBoundingClientRect().width ?? 0;
      return (width > 0 ? width : MAX_TAB_WIDTH_PX) + TAB_GAP_PX;
    };
    return {
      previous: previousTab === undefined ? null : widthAt(displayedIndex - 1),
      next: nextTab === undefined ? null : widthAt(displayedIndex),
    };
  };

  const trackPage = (drag: PageDrag) => {
    const content = contentRef.current;
    if (content === null) return;
    const min = -(drag.step.next ?? 0);
    const max = drag.step.previous ?? 0;
    const offset = rubberbandClamp(
      drag.baseOffset + drag.deltaX,
      min,
      max,
      Math.max(visible.available, 1),
    );
    content.style.transition = "none";
    content.style.transform = `translateX(${offset - visible.offset}px)`;
  };

  const moveDrag = (clientX: number, clientY: number, timeStamp: number) => {
    const drag = pageDrag.current;
    if (drag === null) return;
    drag.deltaX = clientX - drag.startX;
    drag.velocity.add(timeStamp, clientX);
    if (!drag.paging) {
      const deltaY = clientY - drag.startY;
      if (
        Math.abs(deltaY) > PAGE_INTENT_PX &&
        Math.abs(deltaY) > Math.abs(drag.deltaX)
      ) {
        abandonDrag();
        return;
      }
      if (
        Math.abs(drag.deltaX) < PAGE_INTENT_PX ||
        Math.abs(drag.deltaX) <= Math.abs(deltaY)
      ) {
        return;
      }
      drag.paging = true;
      setIsPaging(true);
    }
    trackPage(drag);
  };

  const beginDrag = (touch: Touch | React.Touch, timeStamp: number) => {
    const content = contentRef.current;
    let baseOffset = 0;
    const interruptsSettle = settleTimer.current !== null;
    if (settleTimer.current !== null && content !== null) {
      window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
      baseOffset = readTranslateX(content) + visible.offset;
      content.style.transition = "none";
      content.style.transform = `translateX(${baseOffset - visible.offset}px)`;
    }
    pageDrag.current = {
      id: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      baseOffset,
      deltaX: 0,
      interruptsSettle,
      paging: false,
      step: pageStep(),
      velocity: createVelocityTracker(timeStamp, touch.clientX),
    };
  };

  const abandonDrag = () => {
    const drag = pageDrag.current;
    pageDrag.current = null;
    if (drag !== null && (drag.paging || drag.interruptsSettle)) {
      settlePage(PAGE_SETTLE_MS);
    }
  };

  const settlePage = (settleMs: number) => {
    const content = contentRef.current;
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    if (content !== null) {
      content.style.transition = prefersReducedMotion()
        ? "none"
        : `transform ${settleMs}ms ${GESTURE_SETTLE_EASING}`;
      content.style.transform = restingTransform;
    }
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      if (contentRef.current !== null) contentRef.current.style.transition = "";
      setIsPaging(false);
    }, settleMs);
  };

  const finishDrag = (clientX: number, clientY: number, timeStamp: number) => {
    const pending = pageDrag.current;
    if (
      pending !== null &&
      !pending.paging &&
      Math.abs(clientX - pending.startX) < UNTRACKED_PAGE_MIN_PX
    ) {
      abandonDrag();
      return;
    }
    moveDrag(clientX, clientY, timeStamp);
    const drag = pageDrag.current;
    if (drag === null || !drag.paging) {
      abandonDrag();
      return;
    }
    pageDrag.current = null;
    suppressClickUntil.current = Date.now() + CLICK_SUPPRESSION_MS;
    const { step } = drag;
    const targets: [number, ...number[]] = [0];
    if (step.previous !== null) targets.push(step.previous);
    if (step.next !== null) targets.push(-step.next);
    const release = settleGestureRelease({
      position: drag.baseOffset + drag.deltaX,
      velocityPxPerSec: drag.velocity.velocityPxPerSec(),
      targets,
      maxDurationMs: PAGE_SETTLE_MS,
    });
    settlePage(release.durationMs);
    if (release.target === 0) return;
    playGestureCommitHaptic();
    (release.target < 0 ? nextTab : previousTab)?.onSelect();
  };

  if (activeContentTabId !== null && activeContentTabId !== lastContentTabId) {
    setLastContentTabId(activeContentTabId);
  }

  useEffect(
    () => () => {
      if (settleTimer.current !== null)
        window.clearTimeout(settleTimer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const navigation = navigationRef.current;
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!navigation || !viewport || !content) return;
    ensureActiveTouchTracker(viewport.ownerDocument);
    const measure = () => {
      if (navigation.clientWidth === 0) {
        setVisible((previous) =>
          previous.start === displayedIndex
            ? previous
            : {
                ...previous,
                start: displayedIndex,
                end: displayedIndex + 1,
              },
        );
        return;
      }
      const controls = Array.from(navigation.children).filter(
        (child) => child !== viewport,
      );
      const available = Math.max(
        0,
        navigation.clientWidth -
          controls.reduce(
            (width, child) => width + child.getBoundingClientRect().width,
            0,
          ) -
          controls.length * TAB_GAP_PX,
      );
      const widths = Array.from(content.children, (child) =>
        Math.min(available, child.getBoundingClientRect().width),
      );
      const offsets = [0];
      for (const width of widths)
        offsets.push(offsets[offsets.length - 1] + width + TAB_GAP_PX);
      setVisible((previous) => {
        let start = Math.min(previous.start, displayedIndex);
        const total = (from: number, to: number) =>
          to > from ? offsets[to] - offsets[from] - TAB_GAP_PX : 0;
        while (
          start < displayedIndex &&
          total(start, displayedIndex + 1) > available
        )
          start++;
        let end = Math.min(
          widths.length,
          Math.max(start + 1, displayedIndex + 1),
        );
        while (end < widths.length && total(start, end + 1) <= available) end++;
        while (start > 0 && total(start - 1, end) <= available) start--;
        const width = total(start, end);
        const offset = offsets[start];
        if (
          previous.start === start &&
          previous.end === end &&
          previous.width === width &&
          previous.offset === offset &&
          previous.available === available
        )
          return previous;
        return { start, end, width, offset, available };
      });
    };
    measure();
    return observeSharedResize([navigation, content], {
      read: () => undefined,
      write: measure,
    });
  }, [displayedIndex, tabs]);

  return (
    <div
      className={`flex min-w-0 flex-1 items-center gap-2 ${MACOS_APP_REGION_NO_DRAG_CLASS}`}
      data-testid="mobile-panel-tab-pager"
    >
      <div className="flex shrink-0 items-center gap-1 [&_button]:size-8 max-md:pointer-coarse:[&_button]:size-9">
        {fixedTabs.map((tab) => (
          <TabPill
            compact
            key={tab.id}
            label={tab.label}
            ariaLabel={tab.ariaLabel}
            iconOnly
            leadingVisual={tab.leadingVisual}
            title={tab.label}
            isActive={tab.id === activeTabId}
            onSelect={tab.onSelect}
            closeAction={null}
          />
        ))}
      </div>
      <div
        ref={navigationRef}
        className="flex min-w-0 flex-1 items-center gap-1"
      >
        <Button
          variant="ghost"
          size="icon"
          className={`${PANEL_TAB_CONTROL_CLASS} text-muted-foreground/70`}
          aria-label="Previous tab"
          disabled={previousTab === undefined}
          onClick={() => previousTab?.onSelect()}
        >
          <Icon name="ChevronLeft" />
        </Button>
        <div
          ref={viewportRef}
          data-testid="mobile-panel-tab-viewport"
          data-no-secondary-panel-swipe
          className="min-w-0 shrink-0 touch-pan-y overflow-hidden [&_[data-tab-pill-close]]:text-muted-foreground/70 [&_[data-tab-pill-close]_[data-icon-root]]:size-3.5"
          style={{
            width: Math.min(visible.width, visible.available),
          }}
          onTouchStartCapture={(event) => {
            suppressClickUntil.current = 0;
            const touch = resolveSingleStartTouch(event.nativeEvent);
            if (touch === null) {
              abandonDrag();
              return;
            }
            abandonDrag();
            beginDrag(touch, event.timeStamp);
          }}
          onTouchMoveCapture={(event) => {
            const drag = pageDrag.current;
            const touch =
              drag === null ? null : trackedTouch(event.touches, drag.id);
            if (touch !== null) {
              moveDrag(touch.clientX, touch.clientY, event.timeStamp);
            }
          }}
          onTouchCancelCapture={abandonDrag}
          onTouchEndCapture={(event) => {
            const drag = pageDrag.current;
            const touch =
              drag === null
                ? null
                : trackedTouch(event.changedTouches, drag.id);
            if (touch === null) return;
            finishDrag(touch.clientX, touch.clientY, event.timeStamp);
          }}
          onClickCapture={(event) => {
            if (Date.now() >= suppressClickUntil.current) return;
            suppressClickUntil.current = 0;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <div
            ref={contentRef}
            className="flex w-max items-center gap-1"
            style={{ transform: restingTransform }}
          >
            {tabs.map((displayedTab, index) => (
              <div
                key={displayedTab.id}
                data-panel-tab-measure
                className="flex shrink-0"
                style={{
                  maxWidth: Math.min(MAX_TAB_WIDTH_PX, visible.available),
                  visibility:
                    index >= visible.start - (isPaging ? 1 : 0) &&
                    index < visible.end + (isPaging ? 1 : 0)
                      ? undefined
                      : "hidden",
                }}
                inert={index < visible.start || index >= visible.end}
              >
                <TabPill
                  compact
                  label={displayedTab.label}
                  ariaLabel={displayedTab.ariaLabel}
                  leadingVisual={displayedTab.leadingVisual}
                  title={displayedTab.label}
                  isActive={displayedTab === activeTab}
                  onSelect={displayedTab.onSelect}
                  labelMaxWidthClass="max-w-full"
                  enlargeCloseTargetOnCoarsePointer
                  closeAction={
                    displayedTab.onClose === null
                      ? null
                      : {
                          onClose: displayedTab.onClose,
                          closeLabel: `Close ${displayedTab.label}`,
                        }
                  }
                />
              </div>
            ))}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className={`${PANEL_TAB_CONTROL_CLASS} text-muted-foreground/70`}
          aria-label="Next tab"
          disabled={nextTab === undefined}
          onClick={() => nextTab?.onSelect()}
        >
          <Icon name="ChevronRight" />
        </Button>
        {newTabControl}
      </div>
    </div>
  );
}
