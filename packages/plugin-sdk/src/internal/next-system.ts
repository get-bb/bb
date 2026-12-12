import type { SystemSettings } from "../next-system.js";
import type { ResolveSdk } from "./resources.js";
function scopedSystem(resolve: ResolveSdk, signal: AbortSignal) {
  return () => {
    signal.throwIfAborted();
    return resolve().system;
  };
}
export function systemSettingsService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): SystemSettings {
  const api = scopedSystem(resolve, signal);
  return {
    async updateGeneral(input) {
      return api().updateGeneralSettings(input);
    },
    async replaceKeyboard(input) {
      return api().updateKeyboardSettings(input);
    },
    async updateExperiments(input) {
      return api().updateExperiments(input);
    },
    async reload() {
      return api().reloadConfig();
    },
  };
}
