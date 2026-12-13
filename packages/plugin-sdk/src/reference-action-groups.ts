import type { PluginSdkApp } from "./app-contract.js";

export const experimental_REFERENCE_ACTION_GROUPS = {
  open: "1_open",
  copy: "2_copy",
  save: "3_save",
} as const satisfies PluginSdkApp["experimental_REFERENCE_ACTION_GROUPS"];
