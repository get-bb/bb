import type { PluginBbSdk } from "@get-bb/plugin-sdk";
type Api = PluginBbSdk["system"];
export const systemSettings = "@bb/systemSettings";
export interface SystemSettings {
  updateGeneral: Api["updateGeneralSettings"];
  replaceKeyboard: Api["updateKeyboardSettings"];
  updateExperiments: Api["updateExperiments"];
  reload: Api["reloadConfig"];
}
