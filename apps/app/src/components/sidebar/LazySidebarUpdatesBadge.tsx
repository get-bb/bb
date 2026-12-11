import { useScreenPainted } from "@/hooks/useScreenPainted";
import { defineSplit } from "@/lib/define-split";
import type { SidebarUpdatesBadgeProps } from "./SidebarUpdatesBadge";

const SidebarUpdatesBadge = defineSplit<SidebarUpdatesBadgeProps>({
  id: "sidebar-updates-badge",
  load: () =>
    import("./SidebarUpdatesBadge").then(
      (module) => module.SidebarUpdatesBadge,
    ),
  loading: () => null,
  tier: "preload",
  suspends: false,
});

export function LazySidebarUpdatesBadge(props: SidebarUpdatesBadgeProps) {
  return useScreenPainted() ? <SidebarUpdatesBadge {...props} /> : null;
}
