import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import type { ScopedThreadRef } from "@do-code/shared/types";
import { cn } from "../../lib/utils";
import { selectThreadPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import type { ThreadPanelPresentation } from "../../rightPanelLayout";
import { useChatCanvas } from "./ChatCanvasContext";
import {
  THREAD_DETAILS_CARD_GAP,
  THREAD_DETAILS_CARD_WIDTH,
  resolveThreadDetailsCardDensity,
  resolveThreadDetailsCardLayout,
} from "./threadDetailsCardLayout";
import { observeResize } from "../../lib/observeResize";

export function ThreadDetailsCard({
  threadRef,
  onPresentationChange,
  children,
}: {
  threadRef: ScopedThreadRef;
  onPresentationChange: (presentation: ThreadPanelPresentation) => void;
  children: (density: "full" | "compact" | "essential") => ReactNode;
}) {
  const canvas = useChatCanvas();
  const preferredPlacement = canvas
    ? resolveThreadDetailsCardLayout({
        container: canvas.container,
        lane: canvas.lane,
        frame: null,
        topInset: canvas.detailsCardTopInset,
      })
    : null;
  const placement = canvas
    ? resolveThreadDetailsCardLayout({
        container: canvas.container,
        lane: canvas.lane,
        frame: canvas.layout.frame,
        overlapsDetailsCard: canvas.layout.overlapsDetailsCard,
        topInset: canvas.detailsCardTopInset,
      })
    : null;
  const mode = placement ? "inline" : "popover";
  const topInset = canvas?.detailsCardTopInset ?? 0;
  const inlineOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "inline"),
  );
  const popoverOpen = useRightPanelStore((state) =>
    selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "popover"),
  );
  const [contentElement, setContentElement] = useState<HTMLDivElement | null>(null);
  const measurementKey = `${threadRef.threadId}:${preferredPlacement?.width ?? "popup"}`;
  const [measurements, setMeasurements] = useState({
    key: measurementKey,
    heights: { full: 0, compact: 0 },
    fullContentHeight: 0,
  });
  const contentHeights =
    measurements.key === measurementKey ? measurements.heights : { full: 0, compact: 0 };
  const height = placement?.height ?? Math.max(0, (canvas?.container.height ?? 0) - 52);
  const density = resolveThreadDetailsCardDensity(height, contentHeights);
  const reportDetailsCard = canvas?.reportDetailsCard;
  const cardLeft = preferredPlacement?.x;
  const cardRight = preferredPlacement
    ? preferredPlacement.x + preferredPlacement.width
    : undefined;
  const cardBottom =
    preferredPlacement && measurements.key === measurementKey && measurements.fullContentHeight > 0
      ? preferredPlacement.y + Math.min(measurements.fullContentHeight, preferredPlacement.height)
      : undefined;
  useLayoutEffect(() => {
    reportDetailsCard?.(
      inlineOpen && cardLeft !== undefined && cardRight !== undefined && cardBottom !== undefined
        ? { left: cardLeft, right: cardRight, bottom: cardBottom }
        : null,
    );
  }, [reportDetailsCard, inlineOpen, cardLeft, cardRight, cardBottom]);
  useLayoutEffect(() => () => reportDetailsCard?.(null), [reportDetailsCard]);
  useLayoutEffect(() => {
    onPresentationChange(mode);
    if (mode === "inline" && popoverOpen)
      useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
  }, [mode, onPresentationChange, threadRef, popoverOpen]);
  useLayoutEffect(() => {
    const element = contentElement;
    if (!element || density === "essential") return;
    const measure = () => {
      const frame = element.closest<HTMLElement>("[data-thread-details-card]");
      const next = element.offsetHeight + (frame ? frame.offsetHeight - frame.clientHeight : 0);
      // PR lists and lineage scroll as they expand. Counting them toward density would hide
      // the section and workspace controls when the user asks to see more rows.
      const lists = element.querySelectorAll<HTMLElement>(
        "[data-thread-relationships-panel], [data-thread-details-pr-list]",
      );
      const fittingHeight =
        next - Array.from(lists).reduce((sum, list) => sum + list.offsetHeight, 0);
      setMeasurements((current) => {
        const heights = current.key === measurementKey ? current.heights : { full: 0, compact: 0 };
        const fullContentHeight =
          density === "full"
            ? next
            : current.key === measurementKey
              ? current.fullContentHeight
              : 0;
        return current.key === measurementKey &&
          heights[density] === fittingHeight &&
          current.fullContentHeight === fullContentHeight
          ? current
          : {
              key: measurementKey,
              heights: { ...heights, [density]: fittingHeight },
              fullContentHeight,
            };
      });
    };
    measure();
    return observeResize(element, measure);
  }, [contentElement, density, measurementKey]);
  const popoverShown = mode === "popover" && popoverOpen;
  // The popover closes on a press outside it, but not on the toggle that opens it (which
  // toggles it itself), the find bar it sits beside, or a menu opened from inside it.
  useEffect(() => {
    if (!popoverShown) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (
        target.closest(
          "[data-thread-details-panel], [data-thread-panel-toggle], [data-thread-find-bar], [popover], [role='menu'], [role='listbox'], dialog",
        )
      ) {
        return;
      }
      useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [popoverShown, threadRef]);
  const card = (
    <div
      className={cn(
        "isolate grid max-h-full grid-rows-[minmax(0,1fr)] overflow-hidden rounded-xl border border-(--border-raised) bg-popover text-popover-foreground shadow-[var(--shadow-med)]",
      )}
      style={placement ? { maxHeight: height } : undefined}
      data-thread-details-card
    >
      {/* Rows truncate to the card's width; it scrolls down, never sideways. */}
      <div className="min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div ref={setContentElement}>{children(density)}</div>
      </div>
    </div>
  );
  if (placement) {
    return inlineOpen ? (
      <aside
        aria-label="Thread details"
        // Slides down to make room for the find bar, but returns in the same frame
        // the bar closes: a floating preview below moves up at once and would
        // otherwise overlap the card mid-slide.
        className={cn(
          "absolute z-20",
          topInset > 0 && "transition-[top] duration-150 ease-out motion-reduce:transition-none",
        )}
        style={{
          right: placement.right,
          top: placement.y,
          width: placement.width,
          maxHeight: height,
        }}
        data-density={density}
        data-thread-details-panel="inline"
      >
        {card}
      </aside>
    ) : null;
  }
  // Over the right panel there is no room beside the timeline: the card floats over the thread's
  // top right corner until it is put away (the toggle, Escape, or a press outside it).
  return popoverShown ? (
    <aside
      aria-label="Thread details"
      className="absolute z-30"
      style={{
        right: THREAD_DETAILS_CARD_GAP,
        top: topInset + THREAD_DETAILS_CARD_GAP,
        width: THREAD_DETAILS_CARD_WIDTH,
        maxHeight: height,
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
      }}
      data-density={density}
      data-thread-details-panel="popover"
    >
      {card}
    </aside>
  ) : null;
}
