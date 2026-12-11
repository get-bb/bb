import { createWindowCounter } from "./createWindowCounter";

const navigationGestureBlockers = createWindowCounter(
  Symbol.for("bb.navigation-gesture-blocker-count.v1"),
  "bb:navigation-gesture-blocker-change",
);

export function useNavigationGestureBlocker(active: boolean): void {
  navigationGestureBlockers.useCount(active);
}

export function useIsNavigationGestureBlocked(): boolean {
  return navigationGestureBlockers.useIsCounted();
}
