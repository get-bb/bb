import type { SettingsSectionData } from "@/lib/settings-slots";

export const providersSection: SettingsSectionData = {
  label: "Providers",
  icon: "Bot",
  ownedByOwner: "all",
  search: {
    keywords: ["agents", "models"],
    settings: [
      {
        title: "Allow faster service tiers",
        keywords: ["fast mode", "priority", "speed"],
      },
      {
        title: "Release idle agent sessions",
        keywords: ["memory", "RAM", "timeout", "retention", "cleanup"],
      },
    ],
  },
};
