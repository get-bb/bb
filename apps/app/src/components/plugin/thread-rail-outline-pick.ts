import { useMemo } from "react";
import { THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import {
  usePluginSlotKind,
  type PluginThreadRailOutlineSlot,
} from "@/lib/plugin-slots";
import { createPickPreferenceAtom } from "@/lib/plugin-replacement-preference";

export const threadRailOutlineProviderAtom = createPickPreferenceAtom(
  "threadRail.outlineProvider",
);

export function useInstalledThreadRailOutlines(): readonly PluginThreadRailOutlineSlot[] {
  const slots = usePluginSlotKind("threadRailOutlines");
  return useMemo(
    () => slots.filter(({ pluginId }) => pluginId !== THREAD_PAGE_PLUGIN_ID),
    [slots],
  );
}
