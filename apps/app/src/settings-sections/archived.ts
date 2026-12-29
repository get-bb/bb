import type { SettingsSectionData } from "@/lib/settings-slots";

export const archivedSection: SettingsSectionData = {
  label: "Archived threads",
  icon: "Archive",
  search: {
    keywords: ["archive", "restore", "unarchive"],
    settings: [],
  },
};
