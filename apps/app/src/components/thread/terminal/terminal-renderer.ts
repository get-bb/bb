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
  type PluginTerminalRendererSlot,
} from "@/lib/plugin-slots";

export const terminalRendererProviderAtom =
  createPickPreferenceAtom("terminal.provider");

const rememberedTerminalRenderer = createRememberedAutomatic(
  "bb.terminal-renderer-resolved",
);

export function useTerminalRendererReplacement(): ExclusiveResolution<PluginTerminalRendererSlot> {
  return useExclusiveResolution(
    usePluginSlotKind("terminalRenderers"),
    useAtomValue(terminalRendererProviderAtom),
    REPLACEMENT_RULE,
    rememberedTerminalRenderer,
  );
}
