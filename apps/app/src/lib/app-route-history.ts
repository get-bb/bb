import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import type { Location } from "react-router-dom";

export interface AppRouteHistoryEntry {
  key: string;
  url: string;
}

export interface AppRouteHistoryState {
  entries: AppRouteHistoryEntry[];
  index: number;
}

interface AppRouteHistoryNavigation {
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: (onTraversed?: () => void) => void;
  goForward: (onTraversed?: () => void) => void;
}

export type AppRouteNavigationType = "POP" | "PUSH" | "REPLACE";

function getNormalizedUrl(location: Location): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

export function findBackTargetIndex(
  state: AppRouteHistoryState,
): number | null {
  const currentUrl = state.entries[state.index]?.url;
  if (currentUrl === undefined) {
    return null;
  }
  for (let candidate = state.index - 1; candidate >= 0; candidate -= 1) {
    if (state.entries[candidate].url !== currentUrl) {
      return candidate;
    }
  }
  return null;
}

export function findForwardTargetIndex(
  state: AppRouteHistoryState,
): number | null {
  const currentUrl = state.entries[state.index]?.url;
  if (currentUrl === undefined) {
    return null;
  }
  for (
    let candidate = state.index + 1;
    candidate < state.entries.length;
    candidate += 1
  ) {
    if (state.entries[candidate].url !== currentUrl) {
      return candidate;
    }
  }
  return null;
}

export function hasDistinctAdjacentEntry(
  state: AppRouteHistoryState,
  step: -1 | 1,
): boolean {
  const current = state.entries[state.index];
  const adjacent = state.entries[state.index + step];
  return (
    current !== undefined &&
    adjacent !== undefined &&
    adjacent.url !== current.url
  );
}

export function reduceHistory(
  state: AppRouteHistoryState,
  navigationType: AppRouteNavigationType,
  entry: AppRouteHistoryEntry,
): AppRouteHistoryState {
  switch (navigationType) {
    case "PUSH": {
      const entries = state.entries.slice(0, state.index + 1);
      entries.push(entry);
      return { entries, index: entries.length - 1 };
    }
    case "REPLACE": {
      const entries = state.entries.slice();
      entries[state.index] = entry;
      return { entries, index: state.index };
    }
    case "POP": {
      const matchedIndex = state.entries.findIndex(
        (candidate) =>
          candidate.key === entry.key && candidate.url === entry.url,
      );
      if (matchedIndex >= 0) {
        return { entries: state.entries, index: matchedIndex };
      }
      return { entries: [entry], index: 0 };
    }
  }
}

const EMPTY_HISTORY_STATE: AppRouteHistoryState = { entries: [], index: 0 };
let historyState = EMPTY_HISTORY_STATE;
let lastRecordedLocation: Location | null = null;
const historyListeners = new Set<() => void>();

function recordLocation(
  location: Location,
  navigationType: AppRouteNavigationType,
): void {
  if (lastRecordedLocation === location) {
    return;
  }
  lastRecordedLocation = location;
  const entry = { key: location.key, url: getNormalizedUrl(location) };
  historyState =
    historyState.entries.length === 0
      ? { entries: [entry], index: 0 }
      : reduceHistory(historyState, navigationType, entry);
  for (const listener of historyListeners) {
    listener();
  }
}

function subscribeToHistory(listener: () => void): () => void {
  historyListeners.add(listener);
  return () => {
    historyListeners.delete(listener);
  };
}

export function resetAppRouteHistoryForTest(): void {
  historyState = EMPTY_HISTORY_STATE;
  lastRecordedLocation = null;
}

export function useAppRouteHistoryState(): AppRouteHistoryState {
  return useSyncExternalStore(
    subscribeToHistory,
    () => historyState,
    () => historyState,
  );
}

export function useRouteStateHistoryNavigation(): AppRouteHistoryNavigation {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();

  useEffect(() => {
    recordLocation(location, navigationType);
  }, [location, navigationType]);

  const state = useSyncExternalStore(
    subscribeToHistory,
    () => historyState,
    () => historyState,
  );

  const goBack = useCallback(
    (onTraversed?: () => void) => {
      const current = historyState;
      const target = findBackTargetIndex(current);
      if (target === null) {
        return;
      }
      if (onTraversed !== undefined) {
        window.addEventListener("popstate", onTraversed, { once: true });
      }
      void navigate(target - current.index);
    },
    [navigate],
  );

  const goForward = useCallback(
    (onTraversed?: () => void) => {
      const current = historyState;
      const target = findForwardTargetIndex(current);
      if (target === null) {
        return;
      }
      if (onTraversed !== undefined) {
        window.addEventListener("popstate", onTraversed, { once: true });
      }
      void navigate(target - current.index);
    },
    [navigate],
  );

  return {
    canGoBack: findBackTargetIndex(state) !== null,
    canGoForward: findForwardTargetIndex(state) !== null,
    goBack,
    goForward,
  };
}
