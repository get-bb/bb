import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import type { PluginShellSummary, TerminalSession } from "@bb/server-contract";
import type { ExperimentalTabContext } from "@get-bb/plugin-sdk";
import { getEnvironmentFilePreviewSourceRef } from "@bb/client-core";
import { COARSE_POINTER_COMPACT_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { Icon } from "@bb/shared-ui/icon";
import { PluginIcon, PluginItemIcon } from "@/components/plugin/PluginIcon";
import type { PluginTabPresentations } from "@/components/plugin/PluginTabPresentations";
import { resolvePluginDetailKey } from "@/components/plugin/management/installed-plugin-catalog";
import { parsePluginDetailKey } from "@/components/plugin/plugin-detail-key";
import {
  usePluginCatalogSearch,
  type PluginCatalogSearchEntry,
} from "@/hooks/queries/plugin-catalog-queries";
import {
  useCachedPluginList,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import { usePluginShellSummary } from "@/hooks/queries/plugin-shell-summary-queries";
import { getBrowserUrlHost } from "@/lib/browser-url";
import type {
  PluginDetailFixedPanelTab,
  SecondaryFileFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import { BrowserTabIcon } from "./BrowserTabIcon";
import { RightPanelFileTabIcon } from "./RightPanelFileTabIcon";
import type { RenamePluginDetailTabArgs } from "./useThreadFileTabs";

export interface PanelTabPresentation {
  contentFillsRegion: boolean;
  isPinned: boolean;
  label: string;
  leadingVisual: ReactNode;
  statusLabel: string | null;
  pluginTabContext?: ExperimentalTabContext;
}

interface PanelTabPluginAction {
  pluginId: string;
  id: string;
  icon?: string | null;
  layout?: "padded" | "flush";
  context?: ExperimentalTabContext;
}

export const NO_WORKSPACE_TAGS: ReadonlyMap<string, string> = new Map();

function joinStatus(
  parts: readonly (string | null | undefined)[],
): string | null {
  const present = parts.filter(
    (part): part is string => part !== null && part !== undefined,
  );
  return present.length === 0 ? null : present.join(" · ");
}

function fileName(path: string): string {
  return path.split(/[\\/]/u).at(-1) ?? path;
}

type InstalledPluginsById = ReadonlyMap<string, PluginShellSummary>;

function installedDetailPlugin(
  detailKey: string,
  installed: InstalledPluginsById,
): PluginShellSummary | undefined {
  const { pluginId, listing } = parsePluginDetailKey(detailKey);
  return listing === null ? installed.get(pluginId) : undefined;
}

interface PluginDetailSources {
  installed: InstalledPluginsById;
  cachedPlugins: readonly PluginListItem[] | undefined;
  entries: readonly PluginCatalogSearchEntry[] | undefined;
}

function savedPluginDetailTitle(tab: PluginDetailFixedPanelTab): string | null {
  return tab.title === tab.detailKey ? null : tab.title;
}

function installedPluginDetailTitle(
  tab: PluginDetailFixedPanelTab,
  plugin: PluginShellSummary,
  { cachedPlugins, entries }: PluginDetailSources,
): string {
  if (cachedPlugins !== undefined && entries !== undefined) {
    const resolved = resolvePluginDetailKey(
      tab.detailKey,
      cachedPlugins,
      entries,
    );
    const title = resolved.entry?.displayName ?? resolved.plugin?.name;
    if (title) return title;
  }
  return savedPluginDetailTitle(tab) ?? plugin.name ?? plugin.id;
}

function pluginDetailIdentity(
  tab: PluginDetailFixedPanelTab,
  sources: PluginDetailSources,
) {
  const plugin = installedDetailPlugin(tab.detailKey, sources.installed);
  if (plugin !== undefined) {
    return {
      label: installedPluginDetailTitle(tab, plugin, sources),
      pluginId: plugin.id,
      icon: plugin.icon,
      compactIconUrl: plugin.iconUrl,
    };
  }
  const { entry } = resolvePluginDetailKey(
    tab.detailKey,
    [],
    sources.entries ?? [],
  );
  return {
    label: entry?.displayName ?? tab.title,
    pluginId: entry?.pluginId ?? parsePluginDetailKey(tab.detailKey).pluginId,
    icon: entry?.icon ?? null,
    compactIconUrl: undefined,
  };
}

export function usePanelTabPresenter({
  tabs,
  terminalsById,
  pluginActions,
  pluginPresentations,
  workspaceTags,
  onPluginDetailTitleResolved,
}: {
  tabs: readonly SecondaryFileFixedPanelTab[];
  terminalsById: ReadonlyMap<string, TerminalSession>;
  pluginActions: readonly PanelTabPluginAction[];
  pluginPresentations: PluginTabPresentations;
  workspaceTags: ReadonlyMap<string, string>;
  onPluginDetailTitleResolved: (args: RenamePluginDetailTabArgs) => void;
}): (tab: SecondaryFileFixedPanelTab) => PanelTabPresentation {
  const detailTabs = useMemo(
    () =>
      tabs.filter(
        (tab): tab is PluginDetailFixedPanelTab => tab.kind === "plugin-detail",
      ),
    [tabs],
  );
  const summary = usePluginShellSummary({
    enabled: detailTabs.length > 0,
  }).data;
  const cachedPlugins = useCachedPluginList();
  const installed = useMemo<InstalledPluginsById>(
    () => new Map((summary ?? []).map((plugin) => [plugin.id, plugin])),
    [summary],
  );
  const needsCatalog =
    summary !== undefined &&
    detailTabs.some(
      (tab) => installedDetailPlugin(tab.detailKey, installed) === undefined,
    );
  const entries = usePluginCatalogSearch("", { enabled: needsCatalog }).data
    ?.entries;
  const detailSources = useMemo<PluginDetailSources>(
    () => ({ installed, cachedPlugins, entries }),
    [cachedPlugins, entries, installed],
  );
  useEffect(() => {
    if (summary === undefined) return;
    for (const tab of detailTabs) {
      const { label } = pluginDetailIdentity(tab, detailSources);
      if (label !== tab.title) {
        onPluginDetailTitleResolved({ tabId: tab.id, title: label });
      }
    }
  }, [detailSources, detailTabs, onPluginDetailTitleResolved, summary]);
  return useCallback(
    (tab) => {
      switch (tab.kind) {
        case "browser": {
          const label =
            tab.title ?? (tab.url.length > 0 ? getBrowserUrlHost(tab.url) : "");
          return {
            contentFillsRegion: false,
            isPinned: false,
            label: label.length > 0 ? label : "Browser",
            leadingVisual: (
              <BrowserTabIcon
                tabId={tab.id}
                className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
              />
            ),
            statusLabel: null,
          };
        }
        case "terminal": {
          const session = terminalsById.get(tab.terminalId);
          const workspaceTag =
            session === undefined || session.environmentId === null
              ? undefined
              : workspaceTags.get(session.environmentId);
          return {
            contentFillsRegion: false,
            isPinned: false,
            label: workspaceTag ?? session?.title ?? "Terminal",
            leadingVisual: (
              <Icon
                name="Terminal"
                className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
                aria-hidden
              />
            ),
            statusLabel:
              session === undefined || session.status === "running"
                ? null
                : session.status,
          };
        }
        case "workspace-file-preview":
        case "host-file-preview":
        case "thread-storage-file-preview":
          return {
            contentFillsRegion: false,
            isPinned:
              tab.kind === "thread-storage-file-preview" && tab.isPinned,
            label: fileName(tab.path),
            leadingVisual: <RightPanelFileTabIcon path={tab.path} />,
            statusLabel:
              tab.kind === "workspace-file-preview"
                ? joinStatus([
                    tab.environmentId === null
                      ? null
                      : workspaceTags.get(tab.environmentId),
                    getEnvironmentFilePreviewSourceRef(tab.source),
                  ])
                : null,
          };
        case "attachment-file-preview":
          return {
            contentFillsRegion: false,
            isPinned: false,
            label: tab.name,
            leadingVisual: <RightPanelFileTabIcon path={tab.name} />,
            statusLabel: null,
          };
        case "new-tab":
          return {
            contentFillsRegion: false,
            isPinned: false,
            label: "New tab",
            leadingVisual: (
              <Icon
                name="NewTab"
                className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
                aria-hidden
              />
            ),
            statusLabel: null,
          };
        case "plugin-panel": {
          const action = pluginActions.find(
            (candidate) =>
              candidate.pluginId === tab.pluginId &&
              candidate.id === tab.actionId,
          );
          const presentation = pluginPresentations.get(tab.id);
          return {
            contentFillsRegion:
              tab.fileOpenerOwner !== undefined || action?.layout === "flush",
            isPinned: false,
            label: presentation?.title ?? tab.title,
            leadingVisual: (
              <PluginItemIcon
                pluginId={tab.pluginId}
                icon={presentation?.icon ?? action?.icon ?? null}
                className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS}
              />
            ),
            statusLabel: presentation?.status ?? null,
            ...(action?.context?.kind === "panel"
              ? { pluginTabContext: action.context }
              : {}),
          };
        }
        case "plugin-detail": {
          const identity = pluginDetailIdentity(tab, detailSources);
          return {
            contentFillsRegion: true,
            isPinned: false,
            label: identity.label,
            leadingVisual: (
              <PluginIcon
                pluginId={identity.pluginId}
                icon={identity.icon}
                compactIconUrl={identity.compactIconUrl}
                className="size-3.5"
              />
            ),
            statusLabel: null,
          };
        }
      }
    },
    [
      detailSources,
      pluginActions,
      pluginPresentations,
      terminalsById,
      workspaceTags,
    ],
  );
}
