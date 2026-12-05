import { PaneIcon, PanelRightIcon, TerminalIcon } from "~/lib/icons";
import { Maximize2, Minimize2 } from "~/lib/iconNodes";
import { MorphIcon } from "~/components/MorphIcon";
import { memo } from "react";
import { ToggleButton } from "@astryxdesign/core/ToggleButton";

import type { ThreadPanelPresentation } from "../../rightPanelLayout";
import { preloadThreadTerminal } from "../threadTerminalDrawerLazy"; // agents

function withShortcut(label: string, shortcut: string | null): string {
  return shortcut ? `${label} (${shortcut})` : label;
}

export interface PanelLayoutControlsProps {
  showThreadPanelControl?: boolean;
  showTerminalControl?: boolean;
  showRightPanelControl?: boolean;
  terminalAvailable: boolean;
  terminalOpen: boolean;
  terminalShortcutLabel: string | null;
  threadPanelOpen: boolean;
  threadPanelPresentation: ThreadPanelPresentation;
  threadPanelShortcutLabel: string | null;
  rightPanelAvailable: boolean;
  rightPanelOpen: boolean;
  rightPanelShortcutLabel: string | null;
  rightPanelUnavailableLabel?: string;
  onToggleTerminal: () => void;
  onToggleThreadPanel: () => void;
  onToggleRightPanel: () => void;
}

export const PanelLayoutControls = memo(function PanelLayoutControls({
  showThreadPanelControl = true,
  showTerminalControl = true,
  showRightPanelControl = true,
  terminalAvailable,
  terminalOpen,
  terminalShortcutLabel,
  threadPanelOpen,
  threadPanelShortcutLabel,
  rightPanelAvailable,
  rightPanelOpen,
  rightPanelShortcutLabel,
  rightPanelUnavailableLabel = "Right panel is unavailable",
  onToggleTerminal,
  onToggleThreadPanel,
  onToggleRightPanel,
}: PanelLayoutControlsProps) {
  return (
    <div
      className="flex h-full shrink-0 items-center gap-1"
      data-panel-layout-controls
    >
      {showThreadPanelControl ? (
        <ToggleButton
          isIconOnly
          // agents: each control has a glyph of its own; three panel outlines read alike.
          label="Toggle thread details panel"
          tooltip={withShortcut(
            "Toggle thread details",
            threadPanelShortcutLabel,
          )}
          // agents: BB's pane toggle, the header's last control (as the mock's).
          icon={<PaneIcon className="size-4" />}
          size="sm"
          isPressed={threadPanelOpen}
          onPressedChange={onToggleThreadPanel}
          // The floating card's popover keeps itself open when this toggle is pressed.
          data-thread-panel-toggle
          className="shrink-0"
        />
      ) : null}
      {/* agents: the terminal drawer and the right panel (diff, files, preview) are a
          thread's machine's, so a thread without one has neither control. */}
      {showTerminalControl && terminalAvailable ? (
        <ToggleButton
          isIconOnly
          label="Toggle terminal drawer"
          tooltip={withShortcut(
            "Toggle terminal drawer",
            terminalShortcutLabel,
          )}
          icon={<TerminalIcon className="size-4" />}
          size="sm"
          isPressed={terminalOpen}
          onPressedChange={onToggleTerminal}
          onPointerEnter={preloadThreadTerminal}
          onFocus={preloadThreadTerminal}
          className="shrink-0"
        />
      ) : null}
      {showRightPanelControl && rightPanelAvailable ? (
        <ToggleButton
          isIconOnly
          label="Toggle right panel"
          tooltip={
            rightPanelAvailable
              ? withShortcut("Toggle right panel", rightPanelShortcutLabel)
              : rightPanelUnavailableLabel
          }
          icon={<PanelRightIcon className="size-4" />}
          size="sm"
          isPressed={rightPanelOpen}
          onPressedChange={onToggleRightPanel}
          data-right-panel-toggle
          className="shrink-0"
        />
      ) : null}
    </div>
  );
});

export const RightPanelMaximizeControl = memo(
  function RightPanelMaximizeControl({
    maximized,
    onToggle,
  }: {
    maximized: boolean;
    onToggle: () => void;
  }) {
    const label = maximized ? "Restore panel size" : "Maximize panel";
    return (
      <ToggleButton
        isIconOnly
        label={label}
        tooltip={label}
        icon={
          <MorphIcon
            className="size-4"
            icon={maximized ? Minimize2 : Maximize2}
          />
        }
        size="sm"
        isPressed={maximized}
        onPressedChange={onToggle}
        className="shrink-0"
      />
    );
  },
);
