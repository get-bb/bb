import { useAtomValue } from "jotai";
import {
  createPickPreferenceAtom,
  createRememberedAutomatic,
  REPLACEMENT_RULE,
  useExclusiveResolution,
  type ExclusiveResolution,
} from "@/lib/plugin-replacement-preference";
import {
  usePluginSlotKind,
  type PluginBrowserRendererSlot,
} from "@/lib/plugin-slots";

export const browserRendererProviderAtom =
  createPickPreferenceAtom("browser.provider");

const rememberedBrowserRenderer = createRememberedAutomatic(
  "bb.browser-renderer-resolved",
);

export function useBrowserRendererReplacement(): ExclusiveResolution<PluginBrowserRendererSlot> {
  return useExclusiveResolution(
    usePluginSlotKind("browserRenderers"),
    useAtomValue(browserRendererProviderAtom),
    REPLACEMENT_RULE,
    rememberedBrowserRenderer,
  );
}
