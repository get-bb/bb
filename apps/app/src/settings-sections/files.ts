import type { SettingsSectionData } from "@/lib/settings-slots";

export const filesSection: SettingsSectionData = {
  label: "Files",
  icon: "File",
  search: {
    keywords: ["editor", "open with"],
    settings: [
      {
        title: "Default apps",
        keywords: [
          "editor",
          "directory default",
          "file default",
          "open with",
          "file preferences",
        ],
      },
      {
        title: "File openers",
        keywords: ["extensions", "file types", "viewer", "plugins"],
      },
    ],
  },
};
