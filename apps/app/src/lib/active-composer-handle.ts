import type { PluginComposerApi } from "@get-bb/plugin-sdk";
import {
  createComposerHandleBinding,
  type ComposerHandleBinding,
} from "@get-bb/plugin-sdk/internal/composer-handle";
import type { PluginComposerHost } from "@/components/plugin/plugin-composer-host";
import { detachedComposerController } from "@/lib/plugin-composer-handle";

const activeComposerBindings = new Map<
  string,
  { key: string; binding: ComposerHandleBinding }
>();

export function activeComposerHandle(
  pluginId: string,
  host: PluginComposerHost | null,
): PluginComposerApi | null {
  if (host === null) return null;
  const controller = detachedComposerController(pluginId, host, "The active");
  const existing = activeComposerBindings.get(pluginId);
  if (existing?.key === host.textEffectKey) {
    existing.binding.update(controller);
    return existing.binding.handle;
  }
  const binding = createComposerHandleBinding(host.textEffectKey, controller);
  activeComposerBindings.set(pluginId, { key: host.textEffectKey, binding });
  return binding.handle;
}
