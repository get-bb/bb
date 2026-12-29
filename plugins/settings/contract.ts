import { z } from "zod";
import type { ExperimentKey } from "@bb/domain";
import type { IconName } from "@bb/shared-ui/icon";
import { defineService, event, slot as plainSlot } from "@get-bb/plugin";
import { slot } from "@get-bb/plugin/bb-only";

const settingsChanges = [
  "config-changed",
  "plugins-changed",
  "provider-registrations-changed",
  "host-connected",
  "host-disconnected",
  "provider-cli-status-changed",
  "thread-deleted",
  "archived-changed",
  "parent-changed",
  "people-changed",
] as const;
export type SettingsChange = (typeof settingsChanges)[number];
export const isSettingsChange = (change: string): change is SettingsChange =>
  settingsChanges.some((known) => known === change);

export const Settings = defineService("bb--settings", {
  changed: event(z.object({ changes: z.array(z.string()) }), {
    access: "everyone",
  }),
});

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

export type SettingsPluginPageProps = {
  readonly page: "people" | "mobile";
  readonly pluginId?: string;
};

export const SettingsView = defineService(
  "bb--settings/view",
  {
    section: slot<{}, SettingsSectionData>(),
    searchVisibility: plainSlot<SettingsVisibilityProps>(),
    background: plainSlot(),
    pluginPage: plainSlot<SettingsPluginPageProps>(),
  },
  { on: "app" },
);
