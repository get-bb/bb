import type { SettingsSectionData } from "@/lib/settings-slots";

export const machinesSection: SettingsSectionData = {
  label: "Machines",
  icon: "Laptop",
  layout: "own-header",
  search: {
    keywords: [
      "hosts",
      "computers",
      "remote",
      "connection method",
      "server address",
    ],
    settings: [],
  },
};
