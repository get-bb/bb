import type { SettingsSectionData } from "@/lib/settings-slots";

export const pluginsSection: SettingsSectionData = {
  label: "Installed plugins",
  icon: "Plug02",
  ownedByOwner: "all",
  layout: "full-width",
  search: {
    keywords: ["extensions", "manage", "uninstall"],
    settings: [],
  },
};
