import { useEffect } from "react";
import { useAtomValue } from "jotai";
import {
  createPickPreferenceAtom,
  createRememberedAutomatic,
  PLUGIN_ONLY_RULE,
  useExclusiveResolution,
  type ExclusiveResolution,
  type RememberedAutomatic,
} from "@/lib/plugin-replacement-preference";
import {
  usePluginSlotKind,
  type PluginTerminalRendererSlot,
} from "@/lib/plugin-slots";

const BUNDLED_TERMINAL_RENDERER = "bb--terminals/terminal";

export const terminalRendererProviderAtom =
  createPickPreferenceAtom("terminal.provider");

const lastTerminalRenderer = createRememberedAutomatic(
  "bb.terminal-renderer-resolved",
);
const rememberedTerminalRenderer: RememberedAutomatic = {
  read: () => lastTerminalRenderer.read() ?? BUNDLED_TERMINAL_RENDERER,
  write: lastTerminalRenderer.write,
};

export function useTerminalRendererReplacement(): ExclusiveResolution<PluginTerminalRendererSlot> {
  return useExclusiveResolution(
    usePluginSlotKind("terminalRenderers"),
    useAtomValue(terminalRendererProviderAtom),
    PLUGIN_ONLY_RULE,
    rememberedTerminalRenderer,
  );
}

function preload({ pluginId, preload }: PluginTerminalRendererSlot): void {
  try {
    preload?.();
  } catch (error) {
    console.error(`[plugin:${pluginId}] terminal preload failed`, error);
  }
}

export function usePreloadTerminal(isLikely: boolean): void {
  const replacement = useTerminalRendererReplacement();
  const registration =
    replacement.kind === "plugin" ? replacement.registration : null;
  useEffect(() => {
    if (isLikely && registration !== null) preload(registration);
  }, [isLikely, registration]);
}
