import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["system"];
export const systemSettings = "@bb/systemSettings";
export interface SystemSettings {
  updateGeneral: Api["updateGeneralSettings"];
  replaceKeyboard: Api["updateKeyboardSettings"];
  updateExperiments: Api["updateExperiments"];
  reload: Api["reloadConfig"];
}

export const platform = "@bb/platform";
export interface Platform {
  readonly updates: {
    status: Api["appUpdate"];
    apply: Api["applyAppUpdate"];
    acknowledge: Api["acknowledgeAppUpdate"];
    schedule: Api["experimental_scheduleAppUpdate"];
    cancel: Api["experimental_cancelScheduledAppUpdate"];
    setAuto: Api["experimental_setAppUpdateAuto"];
  };
  readonly cli: {
    status: Api["experimental_cliCommand"];
    install: Api["experimental_installCliCommand"];
    remove: Api["experimental_removeCliCommand"];
    skillsStatus: Api["cliSkillsStatus"];
    installSkills: Api["installCliSkills"];
  };
  readonly mobile: {
    downloads: Api["mobileAppDownloads"];
    releases: Api["mobileAppReleases"];
  };
  quitStatus: Api["quitStatus"];
}

export const aiServices = "@bb/aiServices";
export interface AiServices {
  list: Api["aiServices"];
  select: Api["setAiServiceSelection"];
  test: Api["testAiService"];
  transcribe: Api["transcribeVoice"];
}
export const machineEnvironment = "@bb/machineEnvironment";
export interface MachineEnvironment {
  list: Api["machineEnvironment"];
  set: Api["setMachineEnvironmentVariable"];
  remove: Api["deleteMachineEnvironmentVariable"];
  replace: Api["replaceMachineEnvironment"];
}
