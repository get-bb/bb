import { createContext, type ReactNode } from "react";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import type { IconName } from "@bb/shared-ui/icon";
import type { MarkdownPreviewLinkHandler } from "./markdown-link.js";
import type {
  MarkdownAbsoluteLocalFileLinkRouting,
  MarkdownLocalFileLink,
  MarkdownRelativeLocalFileLinkRouting,
} from "@bb/markdown";

export type MarkdownPreviewLocalFileLinkHandler = (
  link: MarkdownLocalFileLink,
) => boolean;

interface MarkdownLocalFileContextMenuAction {
  id: string;
  icon?: IconName;
  label: ReactNode;
  onSelect: () => void;
  type?: "action";
}

interface MarkdownLocalFileContextMenuSeparator {
  id: string;
  type: "separator";
}

type MarkdownLocalFileContextMenuLeafItem =
  | MarkdownLocalFileContextMenuAction
  | MarkdownLocalFileContextMenuSeparator;

interface MarkdownLocalFileContextMenuSubmenu {
  id: string;
  icon?: IconName;
  items: MarkdownLocalFileContextMenuLeafItem[];
  label: ReactNode;
  type: "submenu";
}

export type MarkdownLocalFileContextMenuItem =
  | MarkdownLocalFileContextMenuLeafItem
  | MarkdownLocalFileContextMenuSubmenu;

type MarkdownLocalFileContextMenuItemsProvider = (
  link: MarkdownLocalFileLink,
) => MarkdownLocalFileContextMenuItem[] | null;

export const MarkdownLocalFileContextMenuContext =
  createContext<MarkdownLocalFileContextMenuItemsProvider | null>(null);

export interface MarkdownLinkActionItem {
  key: string;
  label: string;
  icon: IconName | null;
  disabled: boolean;
  run: () => void;
}

export type MarkdownLinkActionGroups =
  readonly (readonly MarkdownLinkActionItem[])[];

export type MarkdownLinkActionLink = (
  | { kind: "url"; url: string }
  | { kind: "file"; link: MarkdownLocalFileLink }
) & { label: string | null };

export const MarkdownLinkActionsContext = createContext<
  ((link: MarkdownLinkActionLink) => MarkdownLinkActionGroups) | null
>(null);

export const MarkdownLocalFileOpenTargetsContext = createContext<
  readonly WorkspaceOpenTarget[]
>([]);

export interface MarkdownLocalFileLinkRouting {
  absoluteLinks: MarkdownAbsoluteLocalFileLinkRouting;
  hostId: string | null;
  onOpenLink: MarkdownPreviewLocalFileLinkHandler;
  relativeLinks?: MarkdownRelativeLocalFileLinkRouting;
}

export interface MarkdownLocalImageRouting {
  imagesOnly?: true;
  absolutePaths: MarkdownAbsoluteLocalFileLinkRouting;
  relativePaths?: MarkdownRelativeLocalFileLinkRouting;
  resolveSrc: (
    image: MarkdownLocalFileLink,
    sourceKind: "absolute" | "relative",
  ) => string;
}

export interface MarkdownLinkRouting {
  headingAnchors?: true;
  localFile?: MarkdownLocalFileLinkRouting;
  localImage?: MarkdownLocalImageRouting;
  onOpenLink?: MarkdownPreviewLinkHandler;
}
