import { readSettingsSections } from "@/lib/settings-sections";
import { coreSettingsSlots } from "@/settings-sections";

export const CORE_SETTINGS_SECTIONS = readSettingsSections(coreSettingsSlots);
