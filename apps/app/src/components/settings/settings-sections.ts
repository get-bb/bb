import type { IconName } from "@bb/shared-ui/icon";
import type { ExperimentalSettingsSection } from "@get-bb/plugin-sdk";
import { PLUGINS_INSTALLED_DESCRIPTION } from "@/components/plugin/plugins-collection-copy";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";

export const SETTINGS_NAV_SECTIONS = [
  { icon: "Settings", id: "general", label: "General" },
  { icon: "Bot", id: "providers", label: "Providers" },
  { icon: "AiBrain01", id: "ai-services", label: "AI services" },
  { icon: "Palette", id: "appearance", label: "Appearance" },
  { icon: "SlidersHorizontal", id: "keyboard", label: "Keyboard" },
  { icon: "Browser", id: "browser", label: "Browser" },
  { icon: "File", id: "files", label: "Files" },
  { icon: "FolderGit", id: "projects", label: "Projects" },
  { icon: "Laptop", id: "machines", label: "Machines" },
  { icon: "Smartphone", id: "mobile", label: "Mobile" },
  { icon: "SquareUnlock02", id: "devices", label: "Devices" },
  {
    icon: "Lock",
    id: "environment-variables",
    label: "Environment variables",
  },
  { icon: "PackageReceive", id: "updates", label: "Updates" },
  { icon: "Plug02", id: "plugins", label: "Installed plugins" },
  { icon: "Puzzle", id: "marketplaces", label: "Plugin marketplaces" },
  { icon: "Beaker", id: "experiments", label: "Experiments" },
  { icon: "MessageSquare", id: "community", label: "Help & community" },
  { icon: "Archive", id: "archived", label: "Archived threads" },
] as const satisfies readonly {
  icon: IconName;
  id: ExperimentalSettingsSection;
  label: string;
}[];

export type SettingsNavSection = (typeof SETTINGS_NAV_SECTIONS)[number];

export type SettingsSectionId = SettingsNavSection["id"];

const SETTINGS_PAGE_DESCRIPTIONS: Record<SettingsSectionId, string | null> = {
  general: null,
  appearance: null,
  keyboard: null,
  browser: null,
  files: null,
  providers: null,
  "ai-services":
    "Choose services for thread titles, commit messages, and voice input. Automatic prefers bb cloud, then other available services. A service you choose stays selected.",
  "environment-variables": null,
  projects: null,
  archived: null,
  machines: null,
  devices: "Sign in other browsers, phones and computers to this bb.",
  mobile: null,
  updates: null,
  experiments: null,
  community: null,
  plugins: PLUGINS_INSTALLED_DESCRIPTION,
  marketplaces:
    "bb reads plugin catalogs from these marketplaces. Adding one validates and caches its catalog; it never installs, updates, or runs plugin code.",
};

export function getSettingsPageDescription(
  id: SettingsSectionId,
): string | null {
  return SETTINGS_PAGE_DESCRIPTIONS[id];
}

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return SETTINGS_NAV_SECTIONS.some((section) => section.id === value);
}

export function getSettingsSectionLabel(id: SettingsSectionId): string {
  const section = SETTINGS_NAV_SECTIONS.find((entry) => entry.id === id);
  if (section === undefined) throw new Error(`Unknown settings section ${id}`);
  return section.label;
}

export type SettingsTarget =
  | { section: SettingsSectionId }
  | { pluginId: string }
  | { machineId: string }
  | { projectId: string };

export function getSettingsTargetPath(target: SettingsTarget): string {
  if ("section" in target) {
    return target.section === "general"
      ? SETTINGS_ROUTE_PATH
      : `${SETTINGS_ROUTE_PATH}/${encodeURIComponent(target.section)}`;
  }
  if ("pluginId" in target) {
    return `${SETTINGS_ROUTE_PATH}/plugins/${encodeURIComponent(target.pluginId)}`;
  }
  if ("machineId" in target) {
    return `${SETTINGS_ROUTE_PATH}/machines/${encodeURIComponent(target.machineId)}`;
  }
  return `${SETTINGS_ROUTE_PATH}/projects/${encodeURIComponent(target.projectId)}`;
}
