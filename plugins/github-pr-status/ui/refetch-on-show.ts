import { useEffect, useRef } from "react";

const pluginScope = Symbol();
const refreshers = new Map<string | symbol, Set<() => Promise<void>>>();

function refetchIfVisible() {
  if (document.visibilityState === "hidden") return;
  for (const callbacks of refreshers.values()) {
    const first = callbacks.values().next();
    if (!first.done) void first.value();
  }
}

function subscribeToWake(scope: string | symbol, refetch: () => Promise<void>) {
  if (refreshers.size === 0) {
    document.addEventListener("visibilitychange", refetchIfVisible);
    window.addEventListener("pageshow", refetchIfVisible);
  }
  const callbacks = refreshers.get(scope) ?? new Set<() => Promise<void>>();
  callbacks.add(refetch);
  refreshers.set(scope, callbacks);
  return () => {
    callbacks.delete(refetch);
    if (callbacks.size === 0) refreshers.delete(scope);
    if (refreshers.size === 0) {
      document.removeEventListener("visibilitychange", refetchIfVisible);
      window.removeEventListener("pageshow", refetchIfVisible);
    }
  };
}

const shownCounts = new Map<string, number>();

export function useRefetchOnShowAndFocus({
  shown,
  loaded,
  refetch,
  refetchScope = "plugin",
  refreshOnShow,
}: {
  shown: string | null;
  loaded: boolean;
  refetch: () => Promise<void>;
  refetchScope?: "environment" | "plugin";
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
    const unsubscribe = subscribeToWake(
      refetchScope === "plugin" ? pluginScope : shown,
      () => latest.current.refetch(),
    );
    return () => {
      unsubscribe();
      queueMicrotask(() => {
        const count = (shownCounts.get(shown) ?? 1) - 1;
        if (count > 0) shownCounts.set(shown, count);
        else shownCounts.delete(shown);
      });
    };
  }, [shown, refetchScope]);
}
