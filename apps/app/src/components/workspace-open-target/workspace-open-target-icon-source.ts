import type {
  WorkspaceOpenTarget,
  WorkspaceOpenTargetIcon as WorkspaceOpenTargetIconValue,
  WorkspaceOpenTargetId,
} from "@bb/host-daemon-contract";
import androidStudioIcon from "@/assets/workspace-open-target-icons/android-studio.png";
import antigravityIcon from "@/assets/workspace-open-target-icons/antigravity.png";
import bbeditIcon from "@/assets/workspace-open-target-icons/bbedit.png";
import cursorIcon from "@/assets/workspace-open-target-icons/cursor.png";
import devinDesktopIcon from "@/assets/workspace-open-target-icons/devin-desktop.png";
import emacsIcon from "@/assets/workspace-open-target-icons/emacs.png";
import finderIcon from "@/assets/workspace-open-target-icons/finder.png";
import ghosttyIcon from "@/assets/workspace-open-target-icons/ghostty.png";
import golandIcon from "@/assets/workspace-open-target-icons/goland.png";
import intellijIcon from "@/assets/workspace-open-target-icons/intellij.png";
import iterm2Icon from "@/assets/workspace-open-target-icons/iterm2.png";
import phpstormIcon from "@/assets/workspace-open-target-icons/phpstorm.png";
import pycharmIcon from "@/assets/workspace-open-target-icons/pycharm.png";
import rexIcon from "@/assets/workspace-open-target-icons/rex.png";
import riderIcon from "@/assets/workspace-open-target-icons/rider.png";
import rustroverIcon from "@/assets/workspace-open-target-icons/rustrover.png";
import sublimeTextIcon from "@/assets/workspace-open-target-icons/sublime-text.png";
import terminalIcon from "@/assets/workspace-open-target-icons/terminal.png";
import textmateIcon from "@/assets/workspace-open-target-icons/textmate.png";
import vscodeInsidersIcon from "@/assets/workspace-open-target-icons/vscode-insiders.png";
import vscodeIcon from "@/assets/workspace-open-target-icons/vscode.png";
import vscodiumIcon from "@/assets/workspace-open-target-icons/vscodium.png";
import warpIcon from "@/assets/workspace-open-target-icons/warp.png";
import webstormIcon from "@/assets/workspace-open-target-icons/webstorm.svg";
import xcodeIcon from "@/assets/workspace-open-target-icons/xcode.png";
import zedIcon from "@/assets/workspace-open-target-icons/zed.png";
import type { IconName } from "@bb/shared-ui/icon";
import { getWorkspaceOpenTargetFallbackIcon } from "./workspace-open-target-display";

const WORKSPACE_OPEN_TARGET_ICONS: Record<string, string | undefined> = {
  "android-studio": androidStudioIcon,
  antigravity: antigravityIcon,
  bbedit: bbeditIcon,
  cursor: cursorIcon,
  "devin-desktop": devinDesktopIcon,
  emacs: emacsIcon,
  finder: finderIcon,
  ghostty: ghosttyIcon,
  goland: golandIcon,
  intellij: intellijIcon,
  "intellij-idea": intellijIcon,
  iterm2: iterm2Icon,
  phpstorm: phpstormIcon,
  pycharm: pycharmIcon,
  rex: rexIcon,
  rider: riderIcon,
  rustrover: rustroverIcon,
  "sublime-text": sublimeTextIcon,
  terminal: terminalIcon,
  textmate: textmateIcon,
  "vscode-insiders": vscodeInsidersIcon,
  vscode: vscodeIcon,
  vscodium: vscodiumIcon,
  warp: warpIcon,
  webstorm: webstormIcon,
  xcode: xcodeIcon,
  zed: zedIcon,
};

export interface WorkspaceOpenTargetIconSource {
  target?: Pick<WorkspaceOpenTarget, "icon" | "id">;
  targetId?: WorkspaceOpenTargetId;
}

function resolveIcon({
  target,
  targetId,
}: WorkspaceOpenTargetIconSource): WorkspaceOpenTargetIconValue {
  return (
    target?.icon ??
    getWorkspaceOpenTargetFallbackIcon(target?.id ?? targetId ?? "")
  );
}

export function resolveWorkspaceOpenTargetIcon(
  source: WorkspaceOpenTargetIconSource,
): { icon: IconName; imageUrl: string | null } {
  const icon = resolveIcon(source);
  const imageUrl =
    icon.kind === "data-url"
      ? icon.dataUrl
      : icon.kind === "builtin"
        ? (WORKSPACE_OPEN_TARGET_ICONS[icon.name] ?? null)
        : null;
  const symbolName = icon.kind === "symbol" ? icon.name : "app";
  return {
    imageUrl,
    icon:
      symbolName === "file-manager"
        ? "Folder"
        : symbolName === "terminal"
          ? "Terminal"
          : symbolName === "default-app"
            ? "ExternalLink"
            : "AppWindow",
  };
}
