import { useAtomValue } from "@effect/atom-react";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Tooltip } from "@astryxdesign/core/Tooltip";

import { shortcutLabelForCommand } from "~/keybindings";
import { PanelLeft, PanelLeftClose } from "~/lib/iconNodes";
import { keybindingsAtom } from "~/state/server";
import { MorphIcon } from "../MorphIcon";
import { useAppSidebar, useAppSidebarVisibility } from "./appSidebar";

/**
 * The main sidebar's toggle: at the start of the sidebar's header while it is open, and at the
 * top left of the main view while it is closed. Its name is "Toggle main
 * sidebar"; the tooltip says the shortcut, but not on a phone: the drawer's toggle opens under
 * the pointer that opened it, and its tooltip took the first Escape meant for the drawer.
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
  const { toggleSidebar, isMobile } = useAppSidebar();
  const isOpen = useAppSidebarVisibility();
  const keybindings = useAtomValue(keybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle");
  const button = (
    <IconButton
      label="Toggle main sidebar"
      variant="ghost"
      size={size}
      aria-pressed={isOpen}
      data-sidebar="trigger"
      className={className}
      icon={
        <MorphIcon
          className="size-4"
          icon={isOpen ? PanelLeftClose : PanelLeft}
        />
      }
      onClick={toggleSidebar}
    />
  );
  if (isMobile) return button;
  return (
    <Tooltip
      content={shortcut ? `Toggle sidebar (${shortcut})` : "Toggle sidebar"}
      placement={placement}
    >
      {button}
    </Tooltip>
  );
}
