import type { ComponentType } from "react";
import { addedTo, loadPluginApp } from "@get-bb/plugin/testing/app";
import { SettingsView } from "../../../../../plugins/settings/contract";
import { readSettingsSections } from "@/lib/settings-sections";
import { SETTINGS_SLOTS } from "@/lib/settings-slots";
import { coreSettingsSlots } from "@/settings-sections";

const app = await loadPluginApp(
  () => import("../../../../../plugins/settings/app"),
);

export const ALL_SETTINGS_SECTIONS = readSettingsSections([
  ...coreSettingsSlots,
  ...addedTo(app, SettingsView, "section").map((entry) => ({
    ...entry,
    kind: "contribution" as const,
    target: SETTINGS_SLOTS.section,
    component: entry.component as ComponentType<object>,
    order: Number(Reflect.get(entry, "order")),
    pluginId: "bb--settings",
    generation: 0,
  })),
]);
