import { useEffect } from "react";
import { useBottomAnchoredScroll } from "@/components/ui/bottom-anchored-scroll-body.js";
import { useTimelineViewportStore } from "@/lib/timeline-viewport";

export function TimelineViewportScrollSource(): null {
  const store = useTimelineViewportStore();
  const getScrollElement = useBottomAnchoredScroll()?.getScrollElement ?? null;
  useEffect(() => {
    if (store === null) return;
    store.setScrollSource(getScrollElement);
    return () => store.setScrollSource(null);
  }, [getScrollElement, store]);
  return null;
}
