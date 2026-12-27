import type { SettingsSectionData } from "@/lib/settings-slots";

export const pluginsSection: SettingsSectionData = {
  label: "Installed plugins",
  icon: "Plug02",
  layout: "full-width",
  search: {
    keywords: ["extensions", "manage", "uninstall"],
    settings: [],
  },
};
