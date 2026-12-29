import { matchPath, useLocation } from "react-router-dom";
import { useSettingsNavSections } from "@/hooks/useSettingsNavSections";
import { useSettingsSections } from "@/lib/settings-section-memory";
import { usePluginSettingsEntries } from "@/hooks/usePluginSettingsSections";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { usePluginShellSummary } from "@/hooks/queries/plugin-shell-summary-queries";
import {
  SETTINGS_MACHINE_ROUTE_PATH,
  SETTINGS_PLUGIN_ROUTE_PATH,
  SETTINGS_PROJECT_ROUTE_PATH,
  SETTINGS_SECTION_ROUTE_PATH,
} from "@/lib/route-paths";
import type { SettingsNavSection } from "@/lib/settings-sections";
import type { PluginSettingsEntry } from "@/lib/plugin-settings-entries";

const NO_PLUGINS: readonly [] = [];

export interface SettingsNavState {
  activeSection: string | null;
  hasUnknownSection: boolean;
  activePluginId: string | null;
  pluginEntries: readonly PluginSettingsEntry[];
  sections: readonly SettingsNavSection[];
}

export function resolveSettingsRoute({
  pathname,
  search,
  sections,
}: {
  pathname: string;
  search: string;
  sections: readonly Pick<SettingsNavSection, "id">[];
}): Pick<
  SettingsNavState,
  "activePluginId" | "activeSection" | "hasUnknownSection"
> {
  const sectionMatch = matchPath(SETTINGS_SECTION_ROUTE_PATH, pathname);
  const pluginMatch = matchPath(SETTINGS_PLUGIN_ROUTE_PATH, pathname);
  const isInstalledDetail =
    new URLSearchParams(search).get("view") === "installed";
  const activePluginId = isInstalledDetail
    ? null
    : (pluginMatch?.params.pluginId ?? null);
  const machineMatch = matchPath(SETTINGS_MACHINE_ROUTE_PATH, pathname);
  const activeMachineId = machineMatch?.params.hostId ?? null;
  const projectMatch = matchPath(SETTINGS_PROJECT_ROUTE_PATH, pathname);
  const activeProjectId = projectMatch?.params.projectId ?? null;
  const sectionParam = sectionMatch?.params.section;
  const isKnownSection = sections.some(({ id }) => id === sectionParam);
  const hasUnknownSection = sectionParam !== undefined && !isKnownSection;
  const activeSection: string | null =
    isInstalledDetail && pluginMatch !== null
      ? "plugins"
      : activeMachineId !== null
        ? "machines"
        : activeProjectId !== null
          ? "projects"
          : activePluginId !== null
            ? null
            : sectionParam !== undefined && isKnownSection
              ? sectionParam
              : "general";
  return { activePluginId, activeSection, hasUnknownSection };
}

export function useSettingsNavState(): SettingsNavState {
  const location = useLocation();
  const fileOpeners = usePluginSlotKind("fileOpeners");
  const sections = useSettingsNavSections(fileOpeners);
  const allSections = useSettingsSections();
  const pluginListQuery = usePluginShellSummary();

  const { activePluginId, activeSection, hasUnknownSection } =
    resolveSettingsRoute({ ...location, sections: allSections });

  const installedPlugins = pluginListQuery.data ?? NO_PLUGINS;
  const pluginEntries = usePluginSettingsEntries(installedPlugins);

  return {
    activePluginId,
    activeSection,
    hasUnknownSection,
    pluginEntries,
    sections,
  };
}
