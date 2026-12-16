import { defineService, slot } from "./contract.js";

export const SettingsView = defineService(
  "settings/view",
  {
    section: slot<Record<string, never>>(),
  },
  { on: "app" },
);
