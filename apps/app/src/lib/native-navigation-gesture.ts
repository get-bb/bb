import {
  hasDistinctAdjacentEntry,
  type AppRouteHistoryState,
} from "./app-route-history";

export interface NativeNavigationGestureEdges {
  back: boolean;
  forward: boolean;
}

const DISARMED: NativeNavigationGestureEdges = { back: false, forward: false };

let armedEdges = DISARMED;

export function nativeNavigationGestureEdges(): NativeNavigationGestureEdges {
  return armedEdges;
}

export function setNativeNavigationGestureEdges(
  edges: NativeNavigationGestureEdges,
): void {
  armedEdges = edges.back || edges.forward ? edges : DISARMED;
}

export function resolveNativeNavigationGestureEdges({
  history,
  blocked,
}: {
  history: AppRouteHistoryState;
  blocked: boolean;
}): NativeNavigationGestureEdges {
  if (blocked || !hasDistinctAdjacentEntry(history, -1)) return DISARMED;
  return { back: true, forward: hasDistinctAdjacentEntry(history, 1) };
}
