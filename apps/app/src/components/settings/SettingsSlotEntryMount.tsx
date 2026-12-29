import type { ReactNode } from "react";
import { CORE_PLUGIN_ID } from "@bb/domain";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import type { SettingsSlotEntry } from "@/lib/settings-sections";

export function SettingsSlotEntryMount<Props extends object>({
  entry,
  slot,
  input,
}: {
  entry: SettingsSlotEntry<Props>;
  slot: string;
  input: Props;
}): ReactNode {
  const { component: Entry, generation, id, pluginId } = entry;
  if (pluginId === CORE_PLUGIN_ID) return <Entry {...input} />;
  return (
    <PluginSlotMount
      key={generation}
      pluginId={pluginId}
      slotKind={slot}
      slotId={id}
      crashResetKey={String(generation)}
    >
      <Entry {...input} />
    </PluginSlotMount>
  );
}
