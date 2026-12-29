import type { ExperimentKey } from "@bb/domain";
import type { IconName } from "@bb/shared-ui/icon";

export interface SettingsSectionData {
  readonly label: string;
  readonly icon: IconName;
  readonly description?: string;
  /** Shown while one of these is on. */
  readonly experiments?: readonly ExperimentKey[];
  /** "all" hides it from other people. "most" tells them why it is locked. */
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

export const SETTINGS_SLOTS = {
  section: "settings:section",
  searchVisibility: "settings:searchVisibility",
  background: "settings:background",
} as const;
