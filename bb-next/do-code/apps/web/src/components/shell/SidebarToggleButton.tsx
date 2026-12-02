import { useAtomValue } from "@effect/atom-react";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Tooltip } from "@astryxdesign/core/Tooltip";

import { shortcutLabelForCommand } from "~/keybindings";
import { PanelLeft, PanelLeftClose } from "~/lib/iconNodes";
import { keybindingsAtom } from "~/state/server";
import { MorphIcon } from "../MorphIcon";
import { useAppSidebar, useAppSidebarVisibility } from "./appSidebar";

/**
 * The main sidebar's toggle: at the top of the rail on a wide screen, at the top left of the
 * main view and at the start of the drawer's header on a phone. Its name is "Toggle main
 * sidebar"; the tooltip says the shortcut.
 */
export function SidebarToggleButton({
  className,
  placement = "below",
  size = "md",
}: {
  className?: string;
  placement?: "above" | "below" | "start" | "end";
  size?: "sm" | "md";
}) {
  const { toggleSidebar } = useAppSidebar();
  const isOpen = useAppSidebarVisibility();
  const keybindings = useAtomValue(keybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle");
  return (
    <Tooltip
      content={shortcut ? `Toggle sidebar (${shortcut})` : "Toggle sidebar"}
      placement={placement}
    >
      <IconButton
        label="Toggle main sidebar"
        variant="ghost"
        size={size}
        aria-pressed={isOpen}
        data-sidebar="trigger"
        className={className}
        icon={<MorphIcon className="size-4" icon={isOpen ? PanelLeftClose : PanelLeft} />}
        onClick={toggleSidebar}
      />
    </Tooltip>
  );
}
