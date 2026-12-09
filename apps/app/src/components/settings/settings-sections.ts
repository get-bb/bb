import type { IconName } from "@bb/shared-ui/icon";
import type { ExperimentalSettingsSection } from "@get-bb/plugin-sdk";
import { PLUGINS_INSTALLED_DESCRIPTION } from "@/components/plugin/plugins-collection-copy";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";

export const SETTINGS_NAV_GROUPS = [
  { id: "bb", label: null },
  { id: "interface", label: "Interface" },
  { id: "agents", label: "Agents" },
  { id: "projects", label: "Projects" },
  { id: "machines", label: "Machines & devices" },
  { id: "plugins", label: "Plugins" },
] as const;

type SettingsNavGroupId = (typeof SETTINGS_NAV_GROUPS)[number]["id"];

export const SETTINGS_NAV_SECTIONS = [
  { group: "bb", icon: "Settings", id: "general", label: "General" },
  { group: "bb", icon: "PackageReceive", id: "updates", label: "Updates" },
  { group: "bb", icon: "Beaker", id: "experiments", label: "Experiments" },
  {
    group: "bb",
    icon: "MessageSquare",
    id: "community",
    label: "Help & community",
  },
  {
    group: "interface",
    icon: "Palette",
    id: "appearance",
    label: "Appearance",
  },
  {
    group: "interface",
    icon: "SlidersHorizontal",
    id: "keyboard",
    label: "Keyboard",
  },
  { group: "interface", icon: "Browser", id: "browser", label: "Browser" },
  { group: "interface", icon: "File", id: "files", label: "Files" },
  { group: "agents", icon: "Bot", id: "providers", label: "Providers" },
  {
    group: "agents",
    icon: "AiBrain01",
    id: "ai-services",
    label: "AI services",
  },
  { group: "projects", icon: "FolderGit", id: "projects", label: "Projects" },
  {
    group: "projects",
    icon: "Lock",
    id: "environment-variables",
    label: "Environment variables",
  },
  {
    group: "projects",
    icon: "Archive",
    id: "archived",
    label: "Archived threads",
  },
  { group: "machines", icon: "Laptop", id: "machines", label: "Machines" },
  {
    group: "machines",
    icon: "SquareUnlock02",
    id: "devices",
    label: "Devices",
  },
  { group: "machines", icon: "Smartphone", id: "mobile", label: "Mobile" },
  {
    group: "plugins",
    icon: "Plug02",
    id: "plugins",
    label: "Installed plugins",
  },
  {
    group: "plugins",
    icon: "Puzzle",
    id: "marketplaces",
    label: "Marketplaces",
  },
] as const satisfies readonly {
  group: SettingsNavGroupId;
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
  browser:
    "Bring signed-in sessions from a browser on this machine into the bb browser, so previews and agent tabs open already logged in.",
  files: "Choose which apps and viewers open folders and files.",
  providers:
    "Choose which agents you use in bb. Drag to reorder them in provider pickers.",
  "ai-services":
    "Choose services for thread titles, commit messages, and voice input. Automatic prefers bb cloud, then other available services. A service you choose stays selected.",
  "environment-variables":
    "Global variables are available to bb-managed processes on every connected machine. Project variables override them for work in that project.",
  projects:
    "Repositories bb can work in. Drag to change the order projects appear in the sidebar.",
  archived: "Find and restore archived threads from across your projects.",
  machines: null,
  devices: "Sign in other browsers, phones and computers to this bb.",
  mobile: "Use bb from your phone.",
  updates: null,
  experiments: "Early features that are off by default. Opt in to try them.",
  community: "Get help, share feedback, and follow bb's development.",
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
