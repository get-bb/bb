import type { ReactNode } from "react";
import { CORE_PLUGIN_ID } from "@bb/domain";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import type { SettingsSlotEntry } from "@/lib/settings-sections";

export function SettingsSlotEntryMount<Props extends object>({
  entry,
  slot,
  input,
  className,
}: {
  entry: Omit<SettingsSlotEntry<Props>, "component"> & {
    readonly component: SettingsSlotEntry<Props>["component"] | null;
  };
  slot: string;
  input: Props;
  className?: string;
}): ReactNode {
  const { component: Entry, generation, id, pluginId } = entry;
  if (Entry === null) return null;
  if (pluginId === CORE_PLUGIN_ID) return <Entry {...input} />;
  return (
    <PluginSlotMount
      key={generation}
      pluginId={pluginId}
      slotKind={slot}
      slotId={id}
      crashResetKey={String(generation)}
    >
      {className === undefined ? (
        <Entry {...input} />
      ) : (
        <div className={className}>
          <Entry {...input} />
        </div>
      )}
    </PluginSlotMount>
  );
}
