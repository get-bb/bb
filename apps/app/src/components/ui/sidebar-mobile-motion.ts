import type { CSSProperties } from "react";

const SIDEBAR_MOBILE_VIEWPORT_FRACTION = 0.86;
const SIDEBAR_MOBILE_MAX_WIDTH_PX = 360;
const SIDEBAR_WIDTH_MOBILE = `min(${SIDEBAR_MOBILE_VIEWPORT_FRACTION * 100}vw, ${SIDEBAR_MOBILE_MAX_WIDTH_PX}px)`;
export const SIDEBAR_MOBILE_DRAG_SETTLE_MS = 220;
const SIDEBAR_MOBILE_DRAG_SETTLE_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const SIDEBAR_MOBILE_SHELF_SETTLE_TRANSITION = `translate ${SIDEBAR_MOBILE_DRAG_SETTLE_MS}ms ${SIDEBAR_MOBILE_DRAG_SETTLE_EASING}`;
const SIDEBAR_MOBILE_SHELF_BACKDROP_SETTLE_TRANSITION = `opacity ${SIDEBAR_MOBILE_DRAG_SETTLE_MS}ms ${SIDEBAR_MOBILE_DRAG_SETTLE_EASING}, translate ${SIDEBAR_MOBILE_DRAG_SETTLE_MS}ms ${SIDEBAR_MOBILE_DRAG_SETTLE_EASING}`;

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

export function applySidebarMobileDragStyles({
  progress,
  settling,
}: {
  progress: number;
  settling: boolean;
}) {
  const { panel, backdrop, inset } = getSidebarMobileMotionNodes();
  const translate = `${getSidebarMobilePanelWidth() * progress}px`;

  panel?.setAttribute("data-vaul-animate", "false");

  if (inset !== null) {
    inset.setAttribute("data-vaul-animate", "false");
    inset.style.translate = translate;
    inset.style.transition = settling
      ? SIDEBAR_MOBILE_SHELF_SETTLE_TRANSITION
      : "none";
  }

  if (backdrop !== null) {
    backdrop.setAttribute("data-vaul-animate", "false");
    backdrop.style.translate = translate;
    backdrop.style.opacity = String(progress);
    backdrop.style.transition = settling
      ? SIDEBAR_MOBILE_SHELF_BACKDROP_SETTLE_TRANSITION
      : "none";
    backdrop.style.pointerEvents = progress > 0 ? "auto" : "";
  }
}

export function clearSidebarMobileDragAttributes() {
  const { panel, backdrop, inset } = getSidebarMobileMotionNodes();
  panel?.removeAttribute("data-vaul-animate");
  backdrop?.removeAttribute("data-vaul-animate");
  inset?.removeAttribute("data-vaul-animate");
}

export function clearSidebarMobileDragStyles() {
  const { panel, backdrop, inset } = getSidebarMobileMotionNodes();

  panel?.removeAttribute("data-vaul-animate");

  if (inset !== null) {
    inset.removeAttribute("data-vaul-animate");
    inset.style.translate = "";
    inset.style.transition = "";
  }

  if (backdrop !== null) {
    backdrop.removeAttribute("data-vaul-animate");
    backdrop.style.translate = "";
    backdrop.style.opacity = "";
    backdrop.style.transition = "";
    backdrop.style.pointerEvents = "";
  }
}
