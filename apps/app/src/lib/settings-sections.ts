import type { ComponentType } from "react";
import type { ExperimentalSettingsSection } from "@get-bb/plugin-sdk";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import type { PluginSlotSnapshot } from "@/lib/plugin-slots";
import {
  coreSettingsSectionLabel,
  isSettingsSectionId,
} from "@/settings-sections";
import { SETTINGS_SLOTS, type SettingsSectionData } from "./settings-slots";

export type SettingsSectionId = ExperimentalSettingsSection;

export interface SettingsSlotEntry<Props extends object = object> {
  readonly id: string;
  readonly pluginId: string;
  readonly generation: number;
  readonly component: ComponentType<Props>;
}

export interface SettingsNavSection
  extends Omit<SettingsSlotEntry, "component">, SettingsSectionData {
  readonly component: SettingsSlotEntry["component"] | null;
  readonly order: number;
  readonly to: string;
}

function entriesOf(slots: PluginSlotSnapshot["appSlots"], target: string) {
  return slots
    .flatMap((slot) =>
      slot.kind === "contribution" && slot.target === target ? [slot] : [],
    )
    .sort((left, right) => left.order - right.order);
}

export function readSettingsSections(
  slots: PluginSlotSnapshot["appSlots"],
): readonly SettingsNavSection[] {
  return entriesOf(slots, SETTINGS_SLOTS.section).map(
    ({ id, pluginId, generation, component, data, order }) => ({
      ...(data as SettingsSectionData),
      order,
      to: getSettingsSectionPath(id),
      id,
      pluginId,
      generation,
      component,
    }),
  );
}

export function readSettingsSlot<Props extends object>(
  slots: PluginSlotSnapshot["appSlots"],
  slot: "searchVisibility" | "background",
): readonly SettingsSlotEntry<Props>[] {
  return entriesOf(
    slots,
    SETTINGS_SLOTS[slot],
  ) as readonly SettingsSlotEntry<Props>[];
}

export { isSettingsSectionId };
export const getSettingsSectionLabel = coreSettingsSectionLabel;

export function getSettingsSectionPath(id: string): string {
  return id === "general"
    ? SETTINGS_ROUTE_PATH
    : `${SETTINGS_ROUTE_PATH}/${encodeURIComponent(id)}`;
}

export type SettingsTarget =
  | { section: SettingsSectionId }
  | { pluginId: string }
  | { machineId: string }
  | { projectId: string };

export function getSettingsTargetPath(target: SettingsTarget): string {
  if ("section" in target) {
    return getSettingsSectionPath(target.section);
  }
  if ("pluginId" in target) {
    return `${SETTINGS_ROUTE_PATH}/plugins/${encodeURIComponent(target.pluginId)}`;
  }
  if ("machineId" in target) {
    return `${SETTINGS_ROUTE_PATH}/machines/${encodeURIComponent(target.machineId)}`;
  }
  return `${SETTINGS_ROUTE_PATH}/projects/${encodeURIComponent(target.projectId)}`;
}

export const SETTINGS_SEARCH_ANCHOR_STATE_KEY = "settingsSearchAnchor";

export function readSettingsSearchAnchor(state: unknown): string | null {
  if (
    typeof state !== "object" ||
    state === null ||
    !(SETTINGS_SEARCH_ANCHOR_STATE_KEY in state)
  ) {
    return null;
  }
  const anchor = state[SETTINGS_SEARCH_ANCHOR_STATE_KEY];
  return typeof anchor === "string" ? anchor : null;
}
