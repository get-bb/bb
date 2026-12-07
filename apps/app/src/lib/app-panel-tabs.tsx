import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  ExperimentalPanelTabDetail,
  ExperimentalPanelTabs,
  ExperimentalTabContext,
  JsonValue,
} from "@get-bb/plugin-sdk";
import { parsePluginDetailKey } from "@/components/plugin/plugin-detail-key";
import type { SecondaryPanelFixedTab } from "@/components/secondary-panel/ThreadSecondaryPanel";
import type { SecondaryPanelRenderableTab } from "@/components/secondary-panel/secondaryPanelTab";
import { CORE_PLUGIN_ID } from "@bb/domain";
import type { FixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import type { AppPanelController } from "@/lib/app-fixed-tab-navigation";

export interface AppPanelTabEntry {
  key: string;
  title: string;
  status: string | null;
  closable: boolean;
  detail: ExperimentalPanelTabDetail;
  icon: ReactNode;
  select(): void;
  close(): void;
}

export interface AppPanelTabsState {
  entries: readonly AppPanelTabEntry[];
  snapshot: ExperimentalPanelTabs;
}

export const EMPTY_APP_PANEL_TABS_STATE: AppPanelTabsState = {
  entries: [],
  snapshot: { open: false, selectedKey: null, tabs: [] },
};

function parseParams(paramsJson: string | null): JsonValue | null {
  if (paramsJson === null) return null;
  try {
    return JSON.parse(paramsJson) as JsonValue;
  } catch {
    return null;
  }
}

function panelTabDetail(
  tab: FixedPanelTab,
  actionContext: ExperimentalTabContext,
): ExperimentalPanelTabDetail | null {
  switch (tab.kind) {
    case "thread-info":
      return { kind: "info" };
    case "git-diff":
      return null;
    case "plugin-fixed":
      return tab.pluginId === CORE_PLUGIN_ID && tab.tabId === "info"
        ? { kind: "info" }
        : {
            kind: "plugin",
            pluginId: tab.pluginId,
            tab: {
              id: tab.tabId,
              context: { kind: "thread" },
              availability: "fixed",
            },
            params: null,
          };
    case "plugin-page-fixed":
      return {
        kind: "plugin",
        pluginId: tab.pluginId,
        tab: {
          id: tab.fixedTabId,
          context: { kind: "nav-panel", panelId: tab.pageId },
          availability: "fixed",
        },
        params: null,
      };
    case "plugin-panel":
      return {
        kind: "plugin",
        pluginId: tab.pluginId,
        tab: {
          id: tab.actionId,
          context: actionContext,
          availability: "action",
        },
        params: parseParams(tab.paramsJson),
      };
    case "plugin-detail":
      return {
        kind: "plugin-details",
        pluginId: parsePluginDetailKey(tab.detailKey).pluginId,
      };
    case "workspace-file-preview":
    case "host-file-preview":
    case "thread-storage-file-preview":
    case "attachment-file-preview":
      return { kind: "file", path: tab.path };
    case "browser":
      return { kind: "browser", url: tab.url };
    case "terminal":
      return { kind: "terminal", terminalId: tab.terminalId };
    case "new-tab":
      return { kind: "new-tab" };
  }
}

export function buildAppPanelTabsState({
  activeTabId,
  actionContext,
  fixedTabs,
  isOpen,
  tabs,
}: {
  activeTabId: string | null;
  actionContext: ExperimentalTabContext;
  fixedTabs: readonly SecondaryPanelFixedTab[];
  isOpen: boolean;
  tabs: readonly SecondaryPanelRenderableTab[];
}): AppPanelTabsState {
  const entries: AppPanelTabEntry[] = [];
  for (const fixed of fixedTabs) {
    const detail = panelTabDetail(fixed.tab, actionContext);
    if (detail === null) continue;
    entries.push({
      key: fixed.tab.id,
      title: fixed.label,
      status: null,
      closable: false,
      detail,
      icon: fixed.leadingVisual,
      select: fixed.onSelect,
      close: () => undefined,
    });
  }
  for (const tab of tabs) {
    const detail = panelTabDetail(tab.tab, actionContext);
    if (detail === null) continue;
    entries.push({
      key: tab.tab.id,
      title: tab.label,
      status: tab.statusLabel,
      closable: tab.isPinned !== true,
      detail,
      icon: tab.leadingVisual,
      select: tab.onSelect,
      close: tab.onClose,
    });
  }
  return {
    entries,
    snapshot: {
      open: isOpen,
      selectedKey: entries.some(({ key }) => key === activeTabId)
        ? activeTabId
        : null,
      tabs: entries.map(({ key, title, status, closable, detail }) => ({
        key,
        title,
        status,
        closable,
        detail,
      })),
    },
  };
}

function sameDetail(
  left: ExperimentalPanelTabDetail,
  right: ExperimentalPanelTabDetail,
): boolean {
  switch (left.kind) {
    case "info":
    case "new-tab":
      return right.kind === left.kind;
    case "file":
      return right.kind === "file" && right.path === left.path;
    case "browser":
      return right.kind === "browser" && right.url === left.url;
    case "terminal":
      return right.kind === "terminal" && right.terminalId === left.terminalId;
    case "plugin-details":
      return (
        right.kind === "plugin-details" && right.pluginId === left.pluginId
      );
    case "plugin":
      return (
        right.kind === "plugin" &&
        right.pluginId === left.pluginId &&
        right.tab.id === left.tab.id &&
        right.tab.availability === left.tab.availability &&
        right.tab.context.kind === left.tab.context.kind &&
        (right.tab.context.kind !== "nav-panel" ||
          left.tab.context.kind !== "nav-panel" ||
          right.tab.context.panelId === left.tab.context.panelId) &&
        JSON.stringify(right.params) === JSON.stringify(left.params)
      );
  }
}

export function areExperimentalPanelTabsEqual(
  left: ExperimentalPanelTabs,
  right: ExperimentalPanelTabs,
): boolean {
  return (
    left.open === right.open &&
    left.selectedKey === right.selectedKey &&
    left.tabs.length === right.tabs.length &&
    left.tabs.every((tab, index) => {
      const other = right.tabs[index];
      return (
        other !== undefined &&
        tab.key === other.key &&
        tab.title === other.title &&
        tab.status === other.status &&
        tab.closable === other.closable &&
        sameDetail(tab.detail, other.detail)
      );
    })
  );
}

const AppPanelTabsContext = createContext<{
  panel: AppPanelController;
  tabs: ExperimentalPanelTabs;
} | null>(null);

const AppPanelTabEntriesContext = createContext<{
  panel: AppPanelController;
  entries: AppPanelTabsState["entries"];
} | null>(null);

const subscribeToRenderedTabs = () => () => {};

export function useAppPanelTabs(
  panel: AppPanelController,
): ExperimentalPanelTabs {
  const rendered = useContext(AppPanelTabsContext);
  const tabs = rendered?.panel === panel ? rendered.tabs : null;
  const getTabs = tabs === null ? panel.getTabs : () => tabs;
  return useSyncExternalStore(
    tabs === null ? panel.subscribeTabs : subscribeToRenderedTabs,
    getTabs,
    getTabs,
  );
}

export function useAppPanelTabIcon(
  panel: AppPanelController,
  key: string,
): ReactNode {
  const rendered = useContext(AppPanelTabEntriesContext);
  if (rendered?.panel !== panel) return null;
  return rendered.entries.find((entry) => entry.key === key)?.icon ?? null;
}

export function AppPanelTabsProvider({
  panel,
  children,
  ...inputs
}: Parameters<typeof buildAppPanelTabsState>[0] & {
  panel: AppPanelController;
  children: ReactNode;
}) {
  const { entries, snapshot: next } = buildAppPanelTabsState(inputs);
  const [previous, setPrevious] = useState(next);
  const snapshot = areExperimentalPanelTabsEqual(previous, next)
    ? previous
    : next;
  if (snapshot !== previous) setPrevious(snapshot);
  const tabs = useMemo(() => ({ panel, tabs: snapshot }), [panel, snapshot]);
  return (
    <AppPanelTabsContext.Provider value={tabs}>
      <AppPanelTabEntriesContext.Provider value={{ panel, entries }}>
        <AppPanelTabsCommit
          publish={panel.publishTabs}
          state={{ entries, snapshot }}
        />
        {children}
      </AppPanelTabEntriesContext.Provider>
    </AppPanelTabsContext.Provider>
  );
}

function AppPanelTabsCommit({
  publish,
  state,
}: {
  publish: AppPanelController["publishTabs"];
  state: AppPanelTabsState;
}) {
  useLayoutEffect(() => {
    publish(state);
  });
  useLayoutEffect(() => () => publish(EMPTY_APP_PANEL_TABS_STATE), [publish]);
  return null;
}
