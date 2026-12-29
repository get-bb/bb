import { useMemo } from "react";
import {
  threadActivity,
  type ThreadActivityProps,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { contributionsTo } from "./AppOutlet";
import { PluginSlotMount } from "./PluginSlotMount";

export function PluginThreadActivity(props: ThreadActivityProps) {
  const slots = usePluginSlotKind("appSlots");
  const entries = useMemo(
    () => contributionsTo(slots, threadActivity),
    [slots],
  );
  return entries.map(({ pluginId, id, generation, component: Component }) => (
    <PluginSlotMount
      key={[pluginId, id, generation].join(":")}
      pluginId={pluginId}
      slotKind="threadActivity"
      slotId={id}
      crashResetKey={String(generation)}
      crashFallback={null}
    >
      <Component {...props} />
    </PluginSlotMount>
  ));
}
