import type { ExperimentKey } from "@bb/domain";
import type { IconName } from "@bb/shared-ui/icon";
import { defineService, slot as plainSlot } from "@get-bb/plugin";
import { slot } from "@get-bb/plugin/bb-only";

export type SettingsSectionData = {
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
};

export type SettingsVisibilityProps = {
  readonly onHiddenChange: (titles: readonly string[]) => void;
};

export const SettingsView = defineService(
  "bb--settings/view",
  {
    section: slot<{}, SettingsSectionData>(),
    searchVisibility: plainSlot<SettingsVisibilityProps>(),
    background: plainSlot(),
  },
  { on: "app" },
);
