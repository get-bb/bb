import { useLayoutEffect, useRef, type ComponentType } from "react";
import type { Contribution } from "@bb/plugin-runtime";
import type {
  PluginThreadListProps,
  ExperimentalSidebarNavigationProps,
} from "@get-bb/plugin-sdk";
import type {
  NavigationProps,
  ThreadListProps,
  Target,
} from "@get-bb/plugin/sidebar-views";
import { useSidebarNavigation } from "./plugin-sidebar-navigation";

type Bound = { item: Contribution; active: () => boolean };
function useLive(active: () => boolean) {
  const mount = useRef(false);
  useLayoutEffect(() => {
    mount.current = true;
    return () => {
      mount.current = false;
    };
  }, []);
  return () => {
    if (!mount.current || !active())
      throw Error("Sidebar contribution is no longer active");
  };
}
export function ListOutlet({
  item,
  active,
  activeThreadId,
  activeProjectId,
  isCompactViewport,
  experimental_scrollElement: scrollElement,
  onNavigate,
}: Bound & PluginThreadListProps) {
  const check = useLive(active);
  const View = item.component as ComponentType<ThreadListProps>;
  return (
    <View
      activeThreadId={activeThreadId}
      activeProjectId={activeProjectId}
      isCompactViewport={isCompactViewport}
      scrollElement={scrollElement}
      onNavigate={() => {
        check();
        onNavigate();
      }}
    />
  );
}
export function NavigationOutlet({
  item,
  active,
  placement,
  isCompactViewport,
  experimental_Original: Original,
}: Bound & ExperimentalSidebarNavigationProps) {
  const check = useLive(active);
  const state = useSidebarNavigation();
  const latest = useRef(state);
  useLayoutEffect(() => {
    latest.current = state;
  }, [state]);
  const View = item.component as ComponentType<NavigationProps>;
  const items = state.items.map(
    ({ id, label, pluginId, isDisabled, isVisible, isLoading, shortcut }) => ({
      id,
      label,
      pluginId,
      isDisabled,
      isVisible,
      isLoading,
      shortcut: shortcut
        ? { label: shortcut.label, ariaKeyShortcuts: shortcut.ariaKeyShortcuts }
        : null,
    }),
  );
  const activate = (itemId: string, target: Target) => {
    check();
    if (
      !["current", "tab", "split"].includes(target) ||
      !latest.current.items.some(
        (row) =>
          row.id === itemId &&
          row.isVisible &&
          !row.isDisabled &&
          !row.isLoading,
      )
    )
      throw Error("Unavailable navigation target");
    latest.current.actions.activate(itemId, { target });
  };
  return (
    <View
      part="items"
      placement={placement}
      isCompactViewport={isCompactViewport}
      Original={Original}
      items={items}
      activeItemId={state.activeItemId}
      isHomeActive={state.isHomeActive}
      isShortcutModifierHeld={state.isShortcutModifierHeld}
      activate={activate}
    />
  );
}
