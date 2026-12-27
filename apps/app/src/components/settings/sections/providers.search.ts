import type { SettingsSectionSearch } from "../settings-section-search";

export const providersSearch: SettingsSectionSearch = {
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
};
