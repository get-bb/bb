import {
  hasDistinctPreviousEntry,
  type AppRouteHistoryState,
} from "./app-route-history";

export interface NativeNavigationGestureGuards {
  left: boolean;
  right: boolean;
}

export const UNGUARDED_NAVIGATION_EDGES: NativeNavigationGestureGuards = {
  left: false,
  right: false,
};

let guards = UNGUARDED_NAVIGATION_EDGES;

export function nativeNavigationGestureGuards(): NativeNavigationGestureGuards {
  return guards;
}

export function setNativeNavigationGestureGuards(
  next: NativeNavigationGestureGuards,
): void {
  guards = next;
}

export function resolveNativeNavigationGestureArmed({
  history,
  blocked,
}: {
  history: AppRouteHistoryState;
  blocked: boolean;
}): boolean {
  return !blocked && hasDistinctPreviousEntry(history);
}

export function armedNavigationGestureGuards(
  history: AppRouteHistoryState,
): NativeNavigationGestureGuards {
  return { left: true, right: history.index < history.entries.length - 1 };
}
