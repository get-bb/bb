import type { MouseEvent } from "react";
import type { SidebarNavigationTarget } from "@get-bb/plugin/experimental-ui";

export function isNewViewClick(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey;
}

export function clickTarget(event: MouseEvent): SidebarNavigationTarget {
  return isNewViewClick(event) ? "split" : "current";
}
