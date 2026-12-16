import type { ComponentType } from "react";
import * as v from "valibot";
import { defineService, slot } from "./contract.js";

const view = {
  title: v.pipe(v.string(), v.nonEmpty()),
  description: v.optional(v.string()),
};
const list = v.strictObject(view);
const navigation = v.strictObject({
  ...view,
  placement: v.optional(v.picklist(["rail", "list"])),
  header: v.optional(v.boolean()),
});

export interface ThreadListProps {
  activeThreadId: string | null;
  activeProjectId: string | null;
  isCompactViewport: boolean;
  scrollElement: HTMLElement;
  onNavigate(): void;
}
export interface NavigationItem {
  id: string;
  label: string;
  pluginId: string | null;
  isVisible: boolean;
  isDisabled: boolean;
  isLoading: boolean;
  shortcut: { label: string; ariaKeyShortcuts: string } | null;
}
export type Target = "current" | "tab" | "split";
export type NavigationProps = {
  isCompactViewport: boolean;
} & (
  | {
      part: "header";
      width: number;
      controlSize: number;
    }
  | {
      part: "items";
      placement: "rail" | "list";
      items: readonly NavigationItem[];
      activeItemId: string | null;
      isHomeActive: boolean;
      isShortcutModifierHeld: boolean;
      activate(itemId: string, target: Target): void;
      Original: ComponentType;
    }
);

export interface RowMetadataProps {
  threadId: string;
  projectId: string;
  providerId: string;
  displayTitle: string;
  sectionId: string | null;
  parentThreadId: string | null;
}
const row = v.strictObject({ order: v.optional(v.number()) });
export const ThreadRows = defineService(
  "threads/rows",
  {
    rowMetadata: Object.freeze({ ...slot<RowMetadataProps>(), options: row }),
  },
  { on: "app" },
);
export const ThreadLists = defineService(
  "threads/lists",
  {
    threadList: Object.freeze({ ...slot<ThreadListProps>(), options: list }),
  },
  { on: "app" },
);
export const SidebarNavigation = defineService(
  "plugin/navigation",
  {
    navigation: Object.freeze({
      ...slot<NavigationProps>(),
      options: navigation,
    }),
  },
  { on: "app" },
);
export function readThreadList(value: unknown) {
  return Object.freeze(v.parse(list, value));
}
export function readNavigation(value: unknown) {
  return Object.freeze(v.parse(navigation, value));
}
