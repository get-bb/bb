import { useLayoutEffect, useMemo } from "react";
import { useAtomValue } from "jotai";
import {
  AUTOMATIC_REPLACEMENT_PROVIDER,
  effectiveReplacementPreference,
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

const rememberedPick = createRememberedAutomatic("bb.composer-resolved-pick");

export function useNewThreadShellStyle(enabled: boolean) {
  const pick = useAtomValue(composerRendererProviderAtom);
  const composers = usePluginSlotKind("composers");
  return useMemo(() => {
    if (!enabled) return;
    const provider = rememberedComposer.read();
    if (pick !== rememberedPick.read()) return;
    const effective = effectiveReplacementPreference(
      composers,
      pick,
      PLUGIN_ONLY_RULE,
    );
    if (effective !== AUTOMATIC_REPLACEMENT_PROVIDER && effective !== provider)
      return;
    return newThreadShellStyle(provider);
  }, [enabled, pick, composers]);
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
    if (provider && rememberedPick.read() !== preference) {
      rememberedPick.write(preference);
    }
  }, [settled, provider, preference]);
  useRememberSurfaceProvider(
    "composer",
    resolved.kind === "plugin" ? resolved.registration.pluginId : null,
  );
  return resolved;
}
