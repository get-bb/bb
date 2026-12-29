import type { SystemMachineProvider } from "@bb/server-contract";

export const modalProvider: SystemMachineProvider = {
  id: "modal-sandbox",
  displayName: "Modal Sandbox",
  description: "Create a sandbox in your Modal account.",
  icon: "Box",
  logoUrl: null,
  pluginId: "environment-modal-sandbox",
  inputs: null,
  acceptsEmptyInputs: true,
  supportsSuspend: true,
};

export const manualProvider: SystemMachineProvider = {
  ...modalProvider,
  id: "manual",
  displayName: "Manual machine setup",
  description:
    "Run one command on a machine you already have to connect it to this server.",
  icon: "Terminal",
  pluginId: "core",
  supportsSuspend: false,
};
