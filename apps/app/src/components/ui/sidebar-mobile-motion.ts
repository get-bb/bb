import type { CSSProperties } from "react";
import { GESTURE_SETTLE_EASING } from "@bb/shared-ui/lib/gesture-physics";
import {
  isPageHeldBy,
  ownsPageGesture,
  writePageMotion,
  type PageGestureToken,
} from "./page-gesture-owner.js";

const SIDEBAR_MOBILE_VIEWPORT_FRACTION = 0.86;
const SIDEBAR_MOBILE_MAX_WIDTH_PX = 360;
const SIDEBAR_WIDTH_MOBILE = `min(${SIDEBAR_MOBILE_VIEWPORT_FRACTION * 100}vw, ${SIDEBAR_MOBILE_MAX_WIDTH_PX}px)`;
export const SIDEBAR_MOBILE_DRAG_SETTLE_MS = 220;

export type SidebarMobileWidthStyle = CSSProperties & {
  "--sidebar-width-mobile": string;
};

export const sidebarMobileWidthStyle: SidebarMobileWidthStyle = {
  "--sidebar-width-mobile": SIDEBAR_WIDTH_MOBILE,
};

export function getSidebarMobilePanelWidth(): number {
  if (typeof window === "undefined") {
    return SIDEBAR_MOBILE_MAX_WIDTH_PX;
  }

  return Math.min(
    window.innerWidth * SIDEBAR_MOBILE_VIEWPORT_FRACTION,
    SIDEBAR_MOBILE_MAX_WIDTH_PX,
  );
}

function getSidebarMobileMotionNodes(): {
  panel: HTMLElement | null;
  backdrop: HTMLElement | null;
  inset: HTMLElement | null;
} {
  if (typeof document === "undefined") {
    return { panel: null, backdrop: null, inset: null };
  }

  const panel = document.querySelector(
    '[data-sidebar="panel"][data-vaul-drawer-direction]',
  );
  const backdrop = document.querySelector("[data-sidebar-mobile-backdrop]");
  const inset = document.querySelector('[data-sidebar="inset"]');

  return {
    panel: panel instanceof HTMLElement ? panel : null,
    backdrop: backdrop instanceof HTMLElement ? backdrop : null,
    inset: inset instanceof HTMLElement ? inset : null,
  };
}

function sidebarMobileSettleTransition(
  properties: readonly string[],
  settleMs: number,
): string {
  return properties
    .map((property) => `${property} ${settleMs}ms ${GESTURE_SETTLE_EASING}`)
    .join(", ");
}

export function applySidebarMobileDragStyles(
  token: PageGestureToken,
  {
    progress,
    settleMs,
  }: {
    progress: number;
    settleMs: number | null;
  },
) {
  if (!ownsPageGesture(token)) return;
  const { panel, backdrop, inset } = getSidebarMobileMotionNodes();
  const translate = `${getSidebarMobilePanelWidth() * progress}px`;

  panel?.setAttribute("data-vaul-animate", "false");
  inset?.setAttribute("data-vaul-animate", "false");
  backdrop?.setAttribute("data-vaul-animate", "false");
  writePageMotion(token, inset, {
    translate,
    transition:
      settleMs === null
        ? "none"
        : sidebarMobileSettleTransition(["translate"], settleMs),
  });
  writePageMotion(token, backdrop, {
    translate,
    opacity: String(Math.min(1, Math.max(0, progress))),
    transition:
      settleMs === null
        ? "none"
        : sidebarMobileSettleTransition(["opacity", "translate"], settleMs),
    pointerEvents: progress > 0 ? "auto" : "",
  });
}

function releaseSidebarMobileChrome() {
  const { panel, backdrop, inset } = getSidebarMobileMotionNodes();
  panel?.removeAttribute("data-vaul-animate");
  inset?.removeAttribute("data-vaul-animate");
  if (backdrop !== null) {
    backdrop.removeAttribute("data-vaul-animate");
    backdrop.style.translate = "";
    backdrop.style.opacity = "";
    backdrop.style.transition = "";
    backdrop.style.pointerEvents = "";
  }
}

export function clearSidebarMobileDragStyles(token: PageGestureToken | null) {
  if (token !== null && ownsPageGesture(token)) {
    writePageMotion(token, getSidebarMobileMotionNodes().inset, {
      translate: "",
      transition: "",
    });
  } else if (isPageHeldBy("sidebar")) {
    return;
  }
  releaseSidebarMobileChrome();
}
