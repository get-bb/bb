import { useEffect, useSyncExternalStore } from "react";
import { toast, Toaster, type ToasterProps } from "sonner";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { usePreferredTheme } from "@/hooks/useTheme";
import {
  attachSonnerToast,
  getToasterCompactPlacement,
  subscribeToasterCompactPlacement,
} from "./ui/app-toast-runtime";
import { APP_OVERLAY_LAYER } from "./ui/app-overlay-layers";

const COMPACT_TOAST_OFFSET: NonNullable<ToasterProps["offset"]> = {
  top: "calc(env(safe-area-inset-top) + var(--bb-app-chrome-row-height) + 16px)",
  right: "calc(env(safe-area-inset-right) + 16px)",
  left: "calc(env(safe-area-inset-left) + 16px)",
};
const DESKTOP_TOAST_OFFSET: NonNullable<ToasterProps["offset"]> = {
  top: "calc(env(safe-area-inset-top) + 32px)",
  right: "calc(env(safe-area-inset-right) + 32px)",
  bottom: "calc(env(safe-area-inset-bottom) + 32px)",
  left: "calc(env(safe-area-inset-left) + 32px)",
};
const COMPACT_TOAST_SWIPE_DIRECTIONS: NonNullable<
  ToasterProps["swipeDirections"]
> = ["top", "left", "right"];

export function AppToasterView() {
  const theme = usePreferredTheme();
  const compactPlacement = useSyncExternalStore(
    subscribeToasterCompactPlacement,
    getToasterCompactPlacement,
  );
  const isCompactViewportWidth = useIsCompactViewport();
  const isCompactViewport = compactPlacement ?? isCompactViewportWidth;
  useEffect(() => {
    attachSonnerToast(toast);
  }, []);
  return (
    <Toaster
      theme={theme}
      style={{ zIndex: APP_OVERLAY_LAYER.toast }}
      position={isCompactViewport ? "top-center" : "bottom-right"}
      offset={isCompactViewport ? COMPACT_TOAST_OFFSET : DESKTOP_TOAST_OFFSET}
      mobileOffset={isCompactViewport ? COMPACT_TOAST_OFFSET : undefined}
      swipeDirections={
        isCompactViewport ? COMPACT_TOAST_SWIPE_DIRECTIONS : undefined
      }
    />
  );
}
