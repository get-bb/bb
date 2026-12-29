import { useMemo } from "react";
import { useIsMember } from "@/lib/membership";
import {
  buildPluginSettingsEntries,
  type PluginSettingsCandidate,
  type PluginSettingsEntry,
} from "@/lib/plugin-settings-entries";
import {
  usePluginSlotKind,
  type PluginSettingsSectionSlot,
} from "@/lib/plugin-slots";

/** The settings sections of plugins that this person gets to see. */
export function usePluginSettingsSections(): readonly PluginSettingsSectionSlot[] {
  const sections = usePluginSlotKind("settingsSections");
  const isMember = useIsMember();
  return useMemo(
    () =>
      isMember
        ? sections.filter(
            ({ experimental_access }) => experimental_access === "everyone",
          )
        : sections,
    [isMember, sections],
  );
}

/** The plugins with a settings page. Declared settings are the owner's alone. */
export function usePluginSettingsEntries(
  installedPlugins: readonly PluginSettingsCandidate[],
): readonly PluginSettingsEntry[] {
  const sections = usePluginSettingsSections();
  const isMember = useIsMember();
  return useMemo(
    () =>
      buildPluginSettingsEntries({
        installedPlugins: isMember
          ? installedPlugins.map((plugin) => ({
              ...plugin,
              hasSettings: false,
            }))
          : installedPlugins,
        settingsSections: sections.filter(
          ({ experimental_page }) => experimental_page === undefined,
        ),
      }),
    [installedPlugins, isMember, sections],
  );
}
