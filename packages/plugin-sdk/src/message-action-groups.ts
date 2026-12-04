import type { PluginSdkApp } from "./app-contract.js";

export const experimental_MESSAGE_ACTION_GROUPS = {
  copy: "1_copy",
  edit: "2_edit",
  compose: "3_compose",
  branch: "4_branch",
} as const satisfies PluginSdkApp["experimental_MESSAGE_ACTION_GROUPS"];
