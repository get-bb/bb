import { atom, useAtomValue } from "jotai";
import { matchPath } from "react-router-dom";
import type {
  ExperimentalPageTitle,
  PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { usePluginCatalogSearch } from "@/hooks/queries/plugin-catalog-queries";
import {
  PLUGIN_DETAIL_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { resolveToolsBreadcrumbs } from "@/components/tools/tools-navigation";
import { pluginDetailKeyFromRoute } from "@/components/plugin/plugin-detail-key";
import { resolvePluginDetailKey } from "@/components/plugin/management/installed-plugin-catalog";
import { pluginBrowseShelves } from "@/components/plugin/management/plugin-browse-discovery";

export const settingsPageTitleAtom = atom<ExperimentalPageTitle | null>(null);

function routeParameter(pattern: string, key: string, pathname: string) {
  const value = matchPath(pattern, pathname)?.params[key];
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function useCorePageTitle({
  subPath,
}: PluginNavPanelProps): ExperimentalPageTitle | null {
  const { pathname, search } = new URL(subPath, "http://bb.local");
  const publishedSettingsTitle = useAtomValue(settingsPageTitleAtom);
  const settingsTitle =
    matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname) === null
      ? null
      : publishedSettingsTitle;
  const pluginId = routeParameter(
    PLUGIN_DETAIL_ROUTE_PATH,
    "pluginId",
    pathname,
  );
  const plugins = usePluginList({ enabled: pluginId !== undefined });
  const shelfKey = new URLSearchParams(search).get("shelf");
  const catalog = usePluginCatalogSearch("", {
    enabled: pluginId !== undefined || shelfKey !== null,
  });
  const detail = pluginId
    ? resolvePluginDetailKey(
        pluginDetailKeyFromRoute(pluginId, search),
        plugins.data?.plugins ?? [],
        catalog.data?.entries ?? [],
        { allowSourceFallback: false },
      )
    : null;
  if (settingsTitle !== null) return settingsTitle;
  const label =
    detail?.plugin?.name ?? detail?.plugin?.id ?? detail?.entry?.displayName;
  const breadcrumbs = resolveToolsBreadcrumbs(pathname, search, label);
  if (!breadcrumbs) return null;
  const shelf =
    shelfKey && catalog.data
      ? pluginBrowseShelves({
          ...catalog.data,
          entries: catalog.data.entries.filter((entry) => entry.compatible),
        }).find((shelf) => shelf.key === shelfKey)
      : null;
  const trail = breadcrumbs.slice(1);
  if (shelf && trail.length === 1) trail.push({ label: shelf.label });
  const sectionLabel = breadcrumbs[0]?.label ?? "BB";
  const leaf = trail.at(-1)?.label ?? sectionLabel;
  return {
    ...(trail.length === 1 ? { title: leaf } : { breadcrumbs: trail }),
    windowTitle:
      leaf === sectionLabel ? sectionLabel : `${leaf} · ${sectionLabel}`,
  };
}
