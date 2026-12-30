import { useEffect, useRef } from "react";

const refreshers = new Set<() => Promise<void>>();
function refetchIfVisible() {
  if (document.visibilityState === "hidden") return;
  const first = refreshers.values().next();
  if (!first.done) void first.value();
}
const shownCounts = new Map<string, number>();

export function useRefetchOnShowAndFocus({
  shown,
  loaded,
  refetch,
  refreshOnShow,
}: {
  shown: string | null;
  loaded: boolean;
  refetch: () => Promise<void>;
  refreshOnShow?: () => void;
}): void {
  const latest = useRef({ loaded, refetch, refreshOnShow });
  useEffect(() => {
    latest.current = { loaded, refetch, refreshOnShow };
  });
  useEffect(() => {
    if (shown === null) return;
    const shownBefore = shownCounts.get(shown) ?? 0;
    shownCounts.set(shown, shownBefore + 1);
    if (shownBefore === 0) {
      const current = latest.current;
      if (current.refreshOnShow) current.refreshOnShow();
      else if (current.loaded) void current.refetch();
    }
    const refreshPlugin = () => latest.current.refetch();
    refreshers.add(refreshPlugin);
    if (refreshers.size === 1) {
      document.addEventListener("visibilitychange", refetchIfVisible);
      window.addEventListener("pageshow", refetchIfVisible);
    }
    return () => {
      refreshers.delete(refreshPlugin);
      if (refreshers.size === 0) {
        document.removeEventListener("visibilitychange", refetchIfVisible);
        window.removeEventListener("pageshow", refetchIfVisible);
      }
      queueMicrotask(() => {
        const count = (shownCounts.get(shown) ?? 1) - 1;
        if (count > 0) shownCounts.set(shown, count);
        else shownCounts.delete(shown);
      });
    };
  }, [shown]);
}
