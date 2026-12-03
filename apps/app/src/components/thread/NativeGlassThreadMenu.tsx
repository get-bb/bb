import type { PluginThreadActionsInlineItem } from "@get-bb/plugin-sdk";
import type { ReactNode } from "react";
import {
  resolveMenuSfSymbol,
  useNativeChromeSlot,
  type NativeChromeMenuEntry,
} from "@/lib/native-chrome";
import {
  useThreadActionMenuGroups,
  type ThreadActionMenuEntry,
} from "./ThreadActionMenuItems";

const MENU_LABEL = "Thread actions";

function withSymbol(symbol: string | undefined): { symbol?: string } {
  return symbol === undefined ? {} : { symbol };
}

function toNativeMenuEntry({
  action,
}: ThreadActionMenuEntry): NativeChromeMenuEntry {
  const symbol = resolveMenuSfSymbol(action.icon, action.experimental_sfSymbol);
  const base = {
    label: action.label,
    ...(symbol === undefined ? {} : { symbol }),
    ...(action.variant === "destructive" ? { destructive: true } : {}),
    ...(action.disabled ? { disabled: true } : {}),
  };
  const choices = action.choices;
  if (choices === undefined) {
    return { ...base, onPick: () => void action.run() };
  }
  return {
    ...base,
    onPick: () => undefined,
    children: choices.items.map((choice) => ({
      label: choice.label,
      ...withSymbol(resolveMenuSfSymbol(choice.icon, undefined)),
      ...(choice.disabled ? { disabled: true } : {}),
      ...(choice.selected ? { selected: true } : {}),
      onPick: () => void action.run(choice.id),
    })),
  };
}

export function useNativeGlassThreadMenu({
  thread,
  inline,
  requestRename,
}: {
  thread: { id: string };
  inline?: readonly PluginThreadActionsInlineItem[];
  requestRename?: (threadId: string) => void;
}) {
  const groups = useThreadActionMenuGroups({ thread, inline, requestRename });
  return useNativeChromeSlot<HTMLButtonElement>("thread-menu", {
    label: MENU_LABEL,
    symbol: "ellipsis",
    order: 10,
    menu: groups.map((group) => group.map(toNativeMenuEntry)),
  });
}

export function NativeGlassThreadMenu(props: {
  thread: { id: string };
  inline?: readonly PluginThreadActionsInlineItem[];
  requestRename?: (threadId: string) => void;
  children(slotRef: (element: HTMLButtonElement | null) => void): ReactNode;
}) {
  const { attach } = useNativeGlassThreadMenu(props);
  return props.children(attach);
}
