import { useLayoutEffect, useMemo } from "react";
import { useAtomValue } from "jotai";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  replacementProviderKey,
  createPickPreferenceAtom,
  createRememberedAutomatic,
  PLUGIN_ONLY_RULE,
  useExclusiveResolution,
  type ExclusiveResolution,
} from "@/lib/plugin-replacement-preference";
import { usePluginSlotKind, type PluginComposerSlot } from "@/lib/plugin-slots";
import { useRememberSurfaceProvider } from "@/lib/plugin-surface-providers";

import { usePluginFrontendsSettledOnce } from "@/lib/plugin-frontend-boot-state";
import { clearNewThreadShell, newThreadShellStyle } from "./new-thread-shell";

export const composerRendererProviderAtom =
  createPickPreferenceAtom("composer.provider");

const rememberedComposer = createRememberedAutomatic("bb.composer-resolved");

export function useNewThreadShellStyle(enabled: boolean) {
  const pick = useAtomValue(composerRendererProviderAtom);
  return useMemo(() => {
    if (!enabled) return;
    const provider = rememberedComposer.read();
    if (pick !== AUTOMATIC_REPLACEMENT_PROVIDER && pick !== provider) return;
    return newThreadShellStyle(provider);
  }, [enabled, pick]);
}

export function useComposerReplacement(): ExclusiveResolution<PluginComposerSlot> {
  const composers = usePluginSlotKind("composers");
  const preference = useAtomValue(composerRendererProviderAtom);
  const resolved = useExclusiveResolution(
    composers,
    preference,
    PLUGIN_ONLY_RULE,
    rememberedComposer,
  );
  const settled = usePluginFrontendsSettledOnce();
  const provider =
    resolved.kind === "plugin"
      ? replacementProviderKey(resolved.registration)
      : null;
  useLayoutEffect(() => {
    if (
      (settled && !provider) ||
      (provider && provider !== rememberedComposer.read())
    ) {
      clearNewThreadShell();
    }
  }, [settled, provider]);
  useRememberSurfaceProvider(
    "composer",
    resolved.kind === "plugin" ? resolved.registration.pluginId : null,
  );
  return resolved;
}
