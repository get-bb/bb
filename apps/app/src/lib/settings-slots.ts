import type { ExperimentKey } from "@bb/domain";
import type { IconName } from "@bb/shared-ui/icon";

export interface SettingsSectionData {
  readonly label: string;
  readonly icon: IconName;
  readonly description?: string;
  readonly experiments?: readonly ExperimentKey[];
  readonly ownedByOwner?: "all" | "most";
  readonly layout?: "page" | "own-header" | "full-width";
  readonly search: {
    readonly keywords: readonly string[];
    readonly settings: readonly {
      readonly keywords: readonly string[];
      readonly title: string;
    }[];
  };
}

export interface SettingsVisibilityProps {
  readonly onHiddenChange: (titles: readonly string[]) => void;
}

export interface SettingsPluginPageProps {
  readonly page: "people" | "mobile";
  readonly pluginId?: string;
}

export const SETTINGS_PLUGIN_ID = "bb--settings";

export const SETTINGS_SLOTS = {
  section: "bb--settings:view_section",
  searchVisibility: "bb--settings:view_searchVisibility",
  background: "bb--settings:view_background",
  pluginPage: "bb--settings:view_pluginPage",
} as const;
