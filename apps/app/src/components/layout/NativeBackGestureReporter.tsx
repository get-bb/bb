import { useEffect, useLayoutEffect } from "react";
import type { PageToShellMessage } from "@bb/mobile-bridge";
import { useIsNavigationGestureBlocked } from "@bb/shared-ui/hooks/use-navigation-gesture-blocker";
import { useSidebar } from "@/components/ui/sidebar";
import { useAppRouteHistoryState } from "@/lib/app-route-history";
import {
  armedNavigationGestureGuards,
  nativeNavigationGestureGuards,
  resolveNativeNavigationGestureArmed,
  setNativeNavigationGestureGuards,
  NO_NATIVE_NAVIGATION_GESTURE_GUARDS,
  type NativeNavigationGestureGuards,
} from "@/lib/native-navigation-gesture";
import {
  getNativeShell,
  type NativeShell,
} from "@/lib/native-shell/native-shell";

const BACK_GESTURE_REARM_DELAY_MS = 150;

export function NativeBackGestureReporter() {
  const shell = getNativeShell();
  if (shell === null || shell.handshake.backGesture !== true) return null;
  return <ShellBackGestureReporter shell={shell} />;
}

function reportArming(
  shell: NativeShell,
  enabled: boolean,
  guards: NativeNavigationGestureGuards,
): void {
  setNativeNavigationGestureGuards(guards);
  const message: PageToShellMessage = { type: "back-gesture", enabled };
  shell.post(message);
}

function ShellBackGestureReporter({ shell }: { shell: NativeShell }) {
  const history = useAppRouteHistoryState();
  const { openMobile, isMobileSidebarClosing } = useSidebar();
  const overlayOpen = useIsNavigationGestureBlocked();
  const armed = resolveNativeNavigationGestureArmed({
    history,
    blocked: openMobile || isMobileSidebarClosing || overlayOpen,
  });

  useLayoutEffect(() => {
    if (!armed) {
      reportArming(shell, false, NO_NATIVE_NAVIGATION_GESTURE_GUARDS);
      return;
    }
    const guards = armedNavigationGestureGuards(history);
    if (nativeNavigationGestureGuards().left) {
      reportArming(shell, true, guards);
      return;
    }
    const timer = window.setTimeout(
      () => reportArming(shell, true, guards),
      BACK_GESTURE_REARM_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [armed, history, shell]);

  useEffect(
    () => () => reportArming(shell, false, NO_NATIVE_NAVIGATION_GESTURE_GUARDS),
    [shell],
  );

  return null;
}
