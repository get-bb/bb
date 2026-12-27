import type { SettingsSectionData } from "@/lib/settings-slots";

export const updatesSection: SettingsSectionData = {
  label: "Updates",
  icon: "PackageReceive",
  search: {
    keywords: ["upgrade", "version", "release notes", "changelog"],
    settings: [
      { title: "Provider CLIs", keywords: ["agents", "upgrade"] },
      {
        title: "Plugins",
        keywords: ["plugin updates", "outdated", "upgrade"],
      },
    ],
  },
};
