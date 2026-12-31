import { useIsMember } from "@/lib/membership";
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
  const isMember = useIsMember();
  return useScreenPainted() && !isMember ? (
    <SidebarUpdatesBadge {...props} />
  ) : null;
}
