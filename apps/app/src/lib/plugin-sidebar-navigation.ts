import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ExperimentalSidebarNavigationActions,
  ExperimentalSidebarNavigationSplit,
  ExperimentalSidebarNavigationSplitOptions,
  ExperimentalSidebarNavigationState,
  PluginSidebarSplitPane,
} from "@get-bb/plugin-sdk";
import { useOptionalSidebarNavigationModel } from "@/components/sidebar/SidebarNavigationModel";
import { getSidebarNavigationRowContent } from "@/components/sidebar/sidebarNavigationItems";
import { usePaneContentSplitIndicator } from "@/components/sidebar/paneContentSplitIndicator";
import { usePaneContentSplitDrag } from "@/components/sidebar/usePaneContentSplitDrag";

const NOOP_ACTIONS: ExperimentalSidebarNavigationActions = {
  activate() {},
  goHome() {},
  setVisible() {},
  setOrder() {},
  openCustomize() {},
  openDetails() {},
  disablePlugin: () => Promise.resolve(),
  experimental_setSidebarOpen() {},
  experimental_openInSidebar() {},
};

const EMPTY_STATE: ExperimentalSidebarNavigationState = {
  items: [],
  activeItemId: null,
  isHomeActive: false,
  isShortcutModifierHeld: false,
  experimental_sidebarOpen: false,
  experimental_sidebarPanelItemId: null,
  actions: NOOP_ACTIONS,
};

function createMountGuard() {
  let mounted = false;
  return {
    isMounted: () => mounted,
    mount: () => {
      mounted = true;
      return () => {
        mounted = false;
      };
    },
  };
}

function guardActions(
  actions: ExperimentalSidebarNavigationActions,
  isMounted: () => boolean,
): ExperimentalSidebarNavigationActions {
  return {
    activate: (itemId, options) => {
      if (isMounted()) actions.activate(itemId, options);
    },
    goHome: (options) => {
      if (isMounted()) actions.goHome(options);
    },
    setVisible: (itemId, isVisible) => {
      if (isMounted()) actions.setVisible(itemId, isVisible);
    },
    setOrder: (itemIds) => {
      if (isMounted()) actions.setOrder(itemIds);
    },
    openCustomize: () => {
      if (isMounted()) actions.openCustomize();
    },
    openDetails: (itemId) => {
      if (isMounted()) actions.openDetails(itemId);
    },
    disablePlugin: (itemId) =>
      isMounted() ? actions.disablePlugin(itemId) : Promise.resolve(),
    experimental_setSidebarOpen: (open) => {
      if (isMounted()) actions.experimental_setSidebarOpen(open);
    },
    experimental_openInSidebar: (itemId, options) => {
      if (isMounted()) actions.experimental_openInSidebar(itemId, options);
    },
  };
}

export function useSidebarNavigation(): ExperimentalSidebarNavigationState {
  const state = useOptionalSidebarNavigationModel()?.state ?? EMPTY_STATE;
  const [mountGuard] = useState(createMountGuard);
  useLayoutEffect(() => mountGuard.mount(), [mountGuard]);
  const actions = useMemo(
    () => guardActions(state.actions, mountGuard.isMounted),
    [mountGuard, state.actions],
  );
  return useMemo(
    () => ({
      items: state.items,
      activeItemId: state.activeItemId,
      isHomeActive: state.isHomeActive,
      isShortcutModifierHeld: state.isShortcutModifierHeld,
      experimental_sidebarOpen: state.experimental_sidebarOpen,
      experimental_sidebarPanelItemId: state.experimental_sidebarPanelItemId,
      actions,
    }),
    [
      actions,
      state.activeItemId,
      state.experimental_sidebarOpen,
      state.experimental_sidebarPanelItemId,
      state.isHomeActive,
      state.isShortcutModifierHeld,
      state.items,
    ],
  );
}

const PLACEHOLDER_CONTENT = { kind: "new-thread" } as const;

export function useSidebarNavigationSplit(
  itemId: string,
  splitOptions?: ExperimentalSidebarNavigationSplitOptions,
): ExperimentalSidebarNavigationSplit {
  const model = useOptionalSidebarNavigationModel();
  const row = model?.rowsById.get(itemId);
  const target = useMemo(() => {
    const content = row ? getSidebarNavigationRowContent(row) : null;
    return row && content ? { content, label: row.label } : null;
  }, [row]);
  const enabled = target !== null && (model?.splitEnabled ?? false);
  const onNavigate = model?.onNavigate;
  const activation = splitOptions?.activation ?? "sidebar";
  const onDragStartRef = useRef(splitOptions?.onDragStart);
  useEffect(() => {
    onDragStartRef.current = splitOptions?.onDragStart;
  });
  const options = useMemo(
    () => ({
      content: target?.content ?? PLACEHOLDER_CONTENT,
      enabled,
      label: target?.label ?? "",
      dragActivation: activation,
      onDragStart: () => onDragStartRef.current?.(),
      ...(onNavigate ? { onNavigate } : {}),
    }),
    [activation, enabled, onNavigate, target],
  );
  const { onPointerDown } = usePaneContentSplitDrag(options);
  const indicator = usePaneContentSplitIndicator(options.content, enabled);
  return useMemo<ExperimentalSidebarNavigationSplit>(() => {
    const panes: PluginSidebarSplitPane[] | null =
      indicator.miniMap === null
        ? null
        : indicator.miniMap.map((slot) => ({
            paneId: slot.paneId,
            rect: {
              x: slot.rect.x,
              y: slot.rect.y,
              width: slot.rect.w,
              height: slot.rect.h,
            },
            isMe: slot.isMe,
            isFocused: slot.isFocused,
          }));
    return {
      splitProps: onPointerDown ? { onPointerDown } : {},
      isAvailable: onPointerDown !== undefined,
      layout: panes === null ? null : { panes },
    };
  }, [indicator.miniMap, onPointerDown]);
}
