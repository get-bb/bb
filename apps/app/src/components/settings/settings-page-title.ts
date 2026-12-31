import { matchPath } from "react-router-dom";
import type { ExperimentalPageTitle } from "@get-bb/plugin-sdk/app";
import { splitPluginDisplayName } from "@bb/domain/plugin-display-name";
import { useHosts } from "@/hooks/queries/host-queries";
import { usePluginShellSummary } from "@/hooks/queries/plugin-shell-summary-queries";
import { useSettingsSections } from "@/hooks/useSettingsNavSections";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import {
  SETTINGS_MACHINE_ROUTE_PATH,
  SETTINGS_PLUGIN_ROUTE_PATH,
  SETTINGS_PROJECT_ROUTE_PATH,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { resolveSettingsRoute } from "./settings-nav";
import {
  getSettingsSectionLabel,
  getSettingsTargetPath,
  type SettingsNavSection,
} from "@/lib/settings-sections";

interface SettingsCrumb {
  label: string;
  to?: string;
}

export interface SettingsPageTitleNames {
  machineName: (hostId: string) => string | undefined;
  pluginName: (pluginId: string) => string | undefined;
  projectName: (projectId: string) => string | undefined;
  sections: readonly Pick<SettingsNavSection, "id" | "label">[];
}

function isSettingsPath(pathname: string): boolean {
  return (
    matchPath(SETTINGS_ROUTE_PATH, pathname) !== null ||
    matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname) !== null
  );
}

function settingsTitle(trail: readonly SettingsCrumb[]): ExperimentalPageTitle {
  const leaf = trail.at(-1)?.label;
  return {
    breadcrumbs: [{ label: "Settings", to: SETTINGS_ROUTE_PATH }, ...trail],
    windowTitle: leaf === undefined ? "Settings" : `${leaf} · Settings`,
  };
}

function withLeaf(
  parent: SettingsCrumb,
  leaf: string | undefined,
): SettingsCrumb[] {
  return leaf === undefined ? [parent] : [parent, { label: leaf }];
}

export function resolveSettingsPageTitle(
  pathname: string,
  search: string,
  names: SettingsPageTitleNames,
): ExperimentalPageTitle | null {
  if (!isSettingsPath(pathname)) return null;
  const projectId = matchPath(SETTINGS_PROJECT_ROUTE_PATH, pathname)?.params
    .projectId;
  if (projectId !== undefined) {
    return settingsTitle(
      withLeaf(
        {
          label: getSettingsSectionLabel("projects"),
          to: getSettingsTargetPath({ section: "projects" }),
        },
        names.projectName(projectId),
      ),
    );
  }
  const hostId = matchPath(SETTINGS_MACHINE_ROUTE_PATH, pathname)?.params
    .hostId;
  if (hostId !== undefined) {
    return settingsTitle(
      withLeaf(
        {
          label: getSettingsSectionLabel("machines"),
          to: getSettingsTargetPath({ section: "machines" }),
        },
        names.machineName(hostId),
      ),
    );
  }
  const { activePluginId, activeSection } = resolveSettingsRoute({
    pathname,
    search,
    sections: names.sections,
  });
  if (activePluginId !== null) {
    return settingsTitle([
      { label: names.pluginName(activePluginId) ?? activePluginId },
    ]);
  }
  const installedPluginId =
    activeSection === "plugins"
      ? matchPath(SETTINGS_PLUGIN_ROUTE_PATH, pathname)?.params.pluginId
      : undefined;
  if (installedPluginId !== undefined) {
    return settingsTitle(
      withLeaf(
        {
          label: getSettingsSectionLabel("plugins"),
          to: getSettingsTargetPath({ section: "plugins" }),
        },
        names.pluginName(installedPluginId) ?? installedPluginId,
      ),
    );
  }
  const section = names.sections.find(({ id }) => id === activeSection);
  return settingsTitle(section === undefined ? [] : [{ label: section.label }]);
}

export function useSettingsPageTitle(
  pathname: string,
  search: string,
): ExperimentalPageTitle | null {
  const sections = useSettingsSections();
  const onSettings = isSettingsPath(pathname);
  const onMachine =
    onSettings && matchPath(SETTINGS_MACHINE_ROUTE_PATH, pathname) !== null;
  const projects = useSidebarNavigation({ enabled: onSettings }).data?.projects;
  const hosts = useHosts({ enabled: onMachine }).data;
  const plugins = usePluginShellSummary({ enabled: onSettings }).data;
  return resolveSettingsPageTitle(pathname, search, {
    machineName: (hostId) => hosts?.find((host) => host.id === hostId)?.name,
    pluginName: (pluginId) => {
      const plugin = plugins?.find((entry) => entry.id === pluginId);
      if (plugin === undefined) return undefined;
      return splitPluginDisplayName(plugin.name ?? plugin.id).name;
    },
    projectName: (projectId) =>
      projects?.find((project) => project.id === projectId)?.name,
    sections,
  });
}
