import { scopedRequest, type ResolveSdk } from "./resources.js";
import type { Platform, SystemSettings } from "../next-system.js";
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

export function platformService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): Platform {
  const api = scopedSystem(resolve, signal),
    read = scopedRequest(signal);
  return {
    updates: {
      async status(options) {
        return api().appUpdate(read(options));
      },
      async apply(input) {
        return api().applyAppUpdate(input);
      },
      async acknowledge(input) {
        return api().acknowledgeAppUpdate(input);
      },
      async schedule() {
        return api().experimental_scheduleAppUpdate();
      },
      async cancel() {
        return api().experimental_cancelScheduledAppUpdate();
      },
      async setAuto(input) {
        return api().experimental_setAppUpdateAuto(input);
      },
    },
    cli: {
      async status(options) {
        return api().experimental_cliCommand(read(options));
      },
      async install() {
        return api().experimental_installCliCommand();
      },
      async remove() {
        return api().experimental_removeCliCommand();
      },
      async skillsStatus(options) {
        return api().cliSkillsStatus(read(options));
      },
      async installSkills(input) {
        return api().installCliSkills(input);
      },
    },
    mobile: {
      downloads() {
        return api().mobileAppDownloads();
      },
      async releases() {
        return api().mobileAppReleases();
      },
    },
    async quitStatus() {
      return api().quitStatus();
    },
  };
}
