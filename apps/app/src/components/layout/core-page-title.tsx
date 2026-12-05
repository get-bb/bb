import { matchPath } from "react-router-dom";
import type {
  ExperimentalPageTitle,
  PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import {
  PLUGIN_DETAIL_ROUTE_PATH,
  PLUGINS_ROUTE_PATH,
  getInstalledPluginsRoutePath,
} from "@/lib/route-paths";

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
  const pluginId = routeParameter(
    PLUGIN_DETAIL_ROUTE_PATH,
    "pluginId",
    pathname,
  );
  const plugins = usePluginList({ enabled: pluginId !== undefined });
  if (pluginId !== undefined) {
    const label =
      plugins.data?.plugins.find((plugin) => plugin.id === pluginId)?.name ??
      pluginId;
    return {
      breadcrumbs: [
        { label: "Installed", to: getInstalledPluginsRoutePath() },
        { label },
      ],
      windowTitle: `${label} · Plugins`,
    };
  }
  if (
    matchPath(PLUGINS_ROUTE_PATH, pathname) &&
    new URLSearchParams(search).get("view") === "installed"
  ) {
    return { title: "Installed", windowTitle: "Installed · Plugins" };
  }
  return null;
}
