import {
  useCallback,
  useMemo,
  type Dispatch,
  type SetStateAction,
} from "react";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import {
  readSettingsSlot,
  type SettingsNavSection,
  type SettingsSlotEntry,
} from "@/lib/settings-sections";
import {
  SETTINGS_SLOTS,
  type SettingsVisibilityProps,
} from "@/lib/settings-slots";
import type { HiddenSettings } from "@/settings-frame/settings-search";
import { SettingsSlotEntryMount } from "./SettingsSlotEntryMount";

type SetHiddenSettings = Dispatch<SetStateAction<HiddenSettings>>;

function SectionCollector({
  entry,
  onChange,
}: {
  entry: SettingsSlotEntry<SettingsVisibilityProps>;
  onChange: SetHiddenSettings;
}) {
  const { id } = entry;
  const onHiddenChange = useCallback(
    (titles: readonly string[]) =>
      onChange((current) => ({ ...current, [id]: titles })),
    [id, onChange],
  );
  return (
    <SettingsSlotEntryMount
      entry={entry}
      slot={SETTINGS_SLOTS.searchVisibility}
      input={{ onHiddenChange }}
    />
  );
}

export function HiddenSettingsCollector({
  onChange,
  sections,
}: {
  onChange: SetHiddenSettings;
  sections: readonly SettingsNavSection[];
}) {
  const slots = usePluginSlotKind("appSlots");
  const entries = useMemo(
    () => readSettingsSlot<SettingsVisibilityProps>(slots, "searchVisibility"),
    [slots],
  );
  return entries
    .filter((entry) => sections.some((section) => section.id === entry.id))
    .map((entry) => (
      <SectionCollector
        key={`${entry.pluginId}:${entry.id}`}
        entry={entry}
        onChange={onChange}
      />
    ));
}
